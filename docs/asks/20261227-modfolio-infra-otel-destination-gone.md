# 사라진 기록 서버로 보내는 줄을 빼 주세요 (modfolio-infra → modfolio-works)

2026-12-28. 급하지 않습니다. 다음에 배포할 때 함께 하면 됩니다.

기록을 받던 프로그램(SigNoz)은 2026-12-22 에 껐습니다. 그런데 Cloudflare 가 앱의 기록을 `otel.modfolio.io` 로 계속 보내고 모두 502 로 실패합니다. 일곱 저장소를 합쳐 하루 4,200번쯤입니다. 앱의 동작에는 영향이 없습니다.

`main` 의 이 줄에서 `modfolio-signoz` 와 `modfolio-signoz-logs` 를 `destinations` 에서 빼 주세요.

- `apps/app/wrangler.jsonc:26`
- `apps/app/wrangler.jsonc:32`
- `apps/landing/wrangler.jsonc:47`
- `apps/landing/wrangler.jsonc:53`

- 같은 묶음에 `persist` 가 `false` 이면 함께 지우거나 `true` 로 바꿔 주세요. 그대로 두면 기록이 Cloudflare 에도 남지 않아, 탈이 났을 때 볼 것이 없습니다.
- 배포가 끝나면 `ask/modfolio-works/otel-removed` 로 한 줄만 알려 주세요. 일곱 곳이 모두 빠지면 infra 가 보낼 곳과 주소를 지웁니다. 먼저 지우면 이 앱의 배포가 막힐 수 있어 기다립니다.
