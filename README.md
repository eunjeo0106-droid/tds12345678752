# 타워 디펜스 시뮬레이터: 택티컬 웨이브 3D — 배포용 서버

## 실행
```
npm start            # 기본 포트 3000
PORT=8080 npm start  # 포트 지정
```
Node.js 18 이상, 외부 패키지 없음.

## 구성
- `public/index.html` : 게임 페이지 (새로고침할 때마다 로그인 화면이 다시 표시됨)
- `server.js` : 정적 파일 + 인증/랭킹 API
- `data/` : 계정(users.json)과 랭킹(rankings.json) 저장 위치 (자동 생성)

## API
- `POST /api/auth/register` {username, password, displayName}
- `POST /api/auth/login` {username, password}
- `POST /api/auth/guest`
- `POST /api/auth/logout`
- `GET  /api/ranking?season=2026-WINTER`
- `POST /api/ranking` {playerId, name, wins, bestWave, kills, battlePassXp}
