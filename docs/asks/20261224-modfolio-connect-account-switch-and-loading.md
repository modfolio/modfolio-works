# SDK 10.22.0: 새 로딩 화면과 계정 전환 (modfolio-connect, 2026-12-25)

급하지 않습니다. 다음에 이 앱을 고칠 때 함께 해 주세요.

1. `@modfolio/connect-sdk`를 10.22.0으로 올립니다. 로딩 화면이 Connect 로그인 화면과 같은 색, 이름, 모양이 됩니다. 설정할 것은
   없습니다. 앱 전체에 CSP를 씌우는 층이 있으면 `/auth/login`의 답은 빼 주세요. 로딩 화면은 자기 CSP를 스스로 보냅니다.
2. 프로필 메뉴에 «계정 전환» 링크를 넣습니다. 주소는 `/auth/login?prompt=select_account&returnTo=/`이고 SDK의
   `accountSwitchPath("/")`가 같은 값을 줍니다. 로그인 버튼에는 `prompt`를 붙이지 않습니다. 붙이면 이미 로그인한 사람도 매번
   계정을 고릅니다.

로그인 유지 기간이 90일에서 30일로 줄었습니다.
