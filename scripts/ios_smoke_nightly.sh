#!/usr/bin/env bash
# iPhone の夜の確認（ios-simulator-smoke.yml）を始め、GitHub の Mac を借りられなかった時だけ、時間をおいてやり直す（2026-12-28）。
#
#   呼ぶ側: .github/workflows/ios-smoke-nightly.yml（要る権限: actions: write）
#
# 理由: 12/22 から 12/28（日本時間）の 7 回のうち 6 回は、Mac が割り当てられないまま 15 分で GitHub に打ち切られていた
#   （"The job was not acquired by Runner of type hosted even after multiple attempts" / "Due to capacity constraints …"）。
#   job は 1 つの step も始めていないので、timeout-minutes を延ばしても直らない。
#
# 決まり:
#   - やり直すのは「Mac を借りられなかった」回だけ（job に runner が付かず、step が 1 つも無い）。
#     確認が始まってから失敗した回はやり直さず、そのまま失敗で終える（本物の不具合を隠さない）。
#   - 人が止めた回（run の結果が cancelled）もやり直さない。
#   - 最後まで借りられなかった夜も失敗で終える（確認できていないことを、成功に見せない）。
set -uo pipefail

REPO="${GITHUB_REPOSITORY:?}"
WORKFLOW="ios-simulator-smoke.yml"
REF="${SMOKE_REF:-main}"
TAG_BASE="nightly-${GITHUB_RUN_ID:?}-${GITHUB_RUN_ATTEMPT:-1}"
MAX_TRIES="${MAX_TRIES:-4}"
GAP_SEC="${GAP_SEC:-2700}"     # 借りられなかった後、次に試すまで
POLL_SEC="${POLL_SEC:-60}"
MAX_POLLS="${MAX_POLLS:-45}"   # 1 回ぶんの待ち（割り当て待ち 15 分 + 確認 20 分 + 余り）
FIND_POLLS="${FIND_POLLS:-5}"  # 始めたはずの run が一覧に出るまで

# この tag を名前に持つ run（"id status conclusion"。まだ無い・読めない時は空）
find_run() {
  TAG="$1" gh api "repos/$REPO/actions/workflows/$WORKFLOW/runs?event=workflow_dispatch&per_page=30" \
    --jq '[.workflow_runs[] | select(.display_title | endswith("(" + env.TAG + ")"))][0] // empty
          | "\(.id) \(.status) \(.conclusion // "-")"' 2>/dev/null || true
}

# Mac を借りられずに終わったか（読めない時は "false" でなく空）
never_started() {
  gh api "repos/$REPO/actions/runs/$1/jobs" \
    --jq '(.jobs | length) > 0 and all(.jobs[]; (.runner_id // 0) == 0 and ((.steps // []) | length) == 0)' 2>/dev/null || true
}

for ((try = 1; try <= MAX_TRIES; try++)); do
  if [ "$try" -gt 1 ]; then
    echo "$((GAP_SEC / 60)) 分おいて、もう一度試す"
    sleep "$GAP_SEC"
  fi
  tag="$TAG_BASE-$try"
  echo "=== $try/$MAX_TRIES 回目 ($(date -u +%H:%MZ)) $tag"
  if ! gh workflow run "$WORKFLOW" --ref "$REF" --repo "$REPO" -f "tag=$tag"; then
    echo "::error::iPhone の確認を始められなかった（workflow の起動に失敗）"
    exit 1
  fi

  id="" status="" conclusion=""
  for ((poll = 1; poll <= MAX_POLLS; poll++)); do
    sleep "$POLL_SEC"
    line="$(find_run "$tag")"
    if [ -z "$line" ]; then
      [ -z "$id" ] && [ "$poll" -ge "$FIND_POLLS" ] && break
      continue
    fi
    read -r id status conclusion <<<"$line"
    [ "$status" = "completed" ] && break
  done
  url="https://github.com/$REPO/actions/runs/$id"

  if [ -z "$id" ]; then
    echo "::error::始めたはずの確認が一覧に見つからない ($tag)"
    exit 1
  fi
  if [ "$status" != "completed" ]; then
    echo "::error::確認が時間内に終わらなかった $url"
    exit 1
  fi
  if [ "$conclusion" = "success" ]; then
    echo "::notice::iPhone の確認は成功（$try 回目） $url"
    exit 0
  fi
  if [ "$conclusion" = "cancelled" ]; then
    echo "::error::確認が途中で止められた $url"
    exit 1
  fi

  lost=""
  for _ in 1 2 3; do
    lost="$(never_started "$id")"
    [ -n "$lost" ] && break
    sleep "$POLL_SEC"
  done
  if [ "$lost" != "true" ]; then
    echo "::error::iPhone の確認が、始まってから失敗した。中身を見ること $url"
    exit 1
  fi
  echo "::warning::GitHub の Mac を借りられなかった（$try/$MAX_TRIES 回目） $url"
done

echo "::error::GitHub の Mac を $MAX_TRIES 回とも借りられず、今夜は iPhone の確認をしていない（アプリの不具合ではない）"
exit 1
