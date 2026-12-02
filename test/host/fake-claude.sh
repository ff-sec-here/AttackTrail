#!/bin/sh
# Fake `claude` for host tests. Records argv + cwd + stdin, then behaves per $FAKE_MODE.
LOG="${FAKE_LOG:?}"
{ printf 'CWD=%s\n' "$PWD"; for a in "$@"; do printf 'ARG=[%s]\n' "$a"; done; } > "$LOG"
if [ "$1" = "--version" ]; then echo "9.9.9 (Fake Claude)"; exit 0; fi
cat > "$LOG.stdin"
case "${FAKE_MODE:-ok}" in
  ok)    printf '{"type":"result","subtype":"success","is_error":false,"result":"{\\"ok\\":1}","modelUsage":{"claude-haiku-5-5":{}},"usage":{"output_tokens":3}}' ;;
  error) printf '{"type":"result","subtype":"error_during_execution","is_error":true,"result":"model overloaded"}' ;;
  junk)  echo "segfault or whatever" >&2; exit 3 ;;
  huge)  node -e 'process.stdout.write(JSON.stringify({type:"result",subtype:"success",is_error:false,result:"x".repeat(2*1024*1024)}))' ;;
  hang)  sleep 30 & echo "$$ $!" > "$LOG.pid"; wait ;;
esac
