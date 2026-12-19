#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
링고포켓 AI 웹앱 배포 폴더 만들기

index.html·단어 데이터·웹앱 파일(manifest, sw.js, 아이콘)만 골라 webapp/ 폴더에 폴더 없이 모읍니다.
(raw_data 같은 큰 원본 데이터는 넣지 않습니다.)

사용법 (lingopocket 폴더에서):
    python3 make_webapp.py
그다음 webapp 폴더 안의 파일을 GitHub 저장소에 올리면(Upload files) GitHub Pages 주소가 생기고,
iPhone·iPad Safari에서 그 주소를 열어 '홈 화면에 추가'하면 앱처럼 설치됩니다.
"""
import os
import re
import shutil
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "webapp"


def copy(src, dst):
    dst.parent.mkdir(parents=True, exist_ok=True)
    if dst.exists():
        os.chmod(dst, 0o644)
    shutil.copyfile(src, dst)


def main():
    stamp = time.strftime("%Y%m%d%H%M%S")
    OUT.mkdir(exist_ok=True)
    # 모든 파일을 폴더 없이 한 곳에 모읍니다 → GitHub 웹 업로드에서 'choose your files'로 한 번에 올릴 수 있음
    copy(ROOT / "index.html", OUT / "index.html")
    if (ROOT / "app.css").exists():
        copy(ROOT / "app.css", OUT / "app.css")  # 미리 만든 화면 스타일 (깜빡임 방지)
    # 확장 모듈 (index.html 맨 아래에서 불러오는 .js 파일)
    for name in ("adaptive-it.js", "academy-tutor.js", "curriculum-guardrail.js", "graph-linker.js", "local-search.js", "offline-mode.js"):
        if (ROOT / name).exists():
            copy(ROOT / name, OUT / name)
    manifest = (ROOT / "manifest.webmanifest").read_text(encoding="utf-8").replace('"src": "icons/', '"src": "')
    (OUT / "manifest.webmanifest").write_text(manifest, encoding="utf-8")
    for f in (ROOT / "icons").glob("*.png"):
        copy(f, OUT / f.name)
    n = 0
    for f in (ROOT / "data").glob("*.json"):  # _backup 폴더 제외
        copy(f, OUT / f.name)
        n += 1
    # 서비스 워커: 배포할 때마다 버전을 바꿔야 휴대폰에 새 버전이 반영됨
    sw = (ROOT / "sw.js").read_text(encoding="utf-8")
    sw = re.sub(r"const VERSION = '[^']*';", f"const VERSION = 'lingopocket-{stamp}';", sw, count=1)
    (OUT / "sw.js").write_text(sw, encoding="utf-8")
    files = sorted(p.name for p in OUT.iterdir() if p.is_file() and not p.name.startswith("."))
    size = sum((OUT / f).stat().st_size for f in files) / 1024 / 1024
    print(f"완료: webapp/ ({size:.1f}MB, 파일 {len(files)}개, 버전 {stamp})")
    print("올릴 파일:", ", ".join(files))
    print("→ GitHub 저장소 › Add file › Upload files › choose your files 에서 위 파일을 모두 골라 올리세요.")


if __name__ == "__main__":
    main()
