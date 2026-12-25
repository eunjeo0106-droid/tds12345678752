import re, os

src = open('/home/ubuntu/upload/pasted_content.txt', encoding='utf-8').read()
os.makedirs('/home/ubuntu/tds-server/public', exist_ok=True)

# 1) 새로고침할 때마다 로그인 화면 표시: 기존 세션 자동 로그인 제거 + 로드 시 로그아웃
old_auto = "try { const r = await fetch('/api/auth/me', { credentials:'include', cache:'no-store' }); const d = await r.json(); if (d.authenticated) { applySession(d.session); return true; } } catch {}"
new_auto = "// 새로고침할 때마다 로그인 화면이 다시 표시되도록 이전 세션을 항상 종료합니다.\n        try { await fetch('/api/auth/logout', { method:'POST', credentials:'include', cache:'no-store' }); } catch {}"
assert src.count(old_auto) == 1
src = src.replace(old_auto, new_auto)

# 2) 원래 Manus 호스팅 도메인을 가리키는 OG/canonical 메타 제거
start = src.find('<meta property="og:type"')
end = src.find('</head>')
assert start != -1 and end > start
src = src[:start] + src[end:]

# 3) Manus 전용 에디터/분석 스크립트 제거
cut = src.find('<manus-content-root>')
assert cut != -1
src = src[:cut] + '</body>\n</html>\n'

open('/home/ubuntu/tds-server/public/index.html', 'w', encoding='utf-8').write(src)
print('written', len(src))
