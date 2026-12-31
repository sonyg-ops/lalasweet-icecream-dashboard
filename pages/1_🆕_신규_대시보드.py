# -*- coding: utf-8 -*-
"""
빙과 신규 대시보드 (제과 영상팀 인지 웹 대시보드 화면을 빙과용으로 이식, 2026-12-31)
- 데이터: 기존과 같은 data/통합RD_마스터.parquet (매일 자동 수집분)
- 화면: pages/new_dashboard.html (필터·KPI·6개 탭·일/주/월 추이) + 최상단 [인지|전환] 토글
- 제품군 목록은 streamlit_app.py의 PRODUCT_GROUPS를 그대로 읽는다 (관리 장소를 늘리지 않기 위해)
"""
import ast
import json
import os

import pandas as pd
import streamlit as st
import streamlit.components.v1 as components

st.set_page_config(
    page_title="빙과 광고 대시보드 (신규)",
    page_icon="🍦",
    layout="wide",
    initial_sidebar_state="collapsed",
)
st.markdown(
    "<style>.block-container{padding-top:2.2rem;padding-bottom:0;padding-left:1rem;"
    "padding-right:1rem;max-width:100%;}</style>",
    unsafe_allow_html=True,
)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PARQUET = os.path.join(ROOT, "data", "통합RD_마스터.parquet")
TEMPLATE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "new_dashboard.html")
MEDIA = {"Meta": "메타", "YouTube": "유튜브", "TikTok": "틱톡"}


def product_groups() -> dict:
    """streamlit_app.py 안의 PRODUCT_GROUPS 딕셔너리를 실행 없이 읽어온다."""
    with open(os.path.join(ROOT, "streamlit_app.py"), encoding="utf-8") as f:
        tree = ast.parse(f.read())
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(getattr(t, "id", None) == "PRODUCT_GROUPS" for t in node.targets):
            return ast.literal_eval(node.value)
    return {}


@st.cache_data(ttl=3600, show_spinner="데이터 준비 중...")
def build_payload(_mtime: float) -> str:
    code2grp = {c: g for g, cs in product_groups().items() for c in cs}
    cols = ["날짜", "매체", "광고목적", "캠페인명", "소재명", "제작월", "제품코드", "스킴명", "대분류 포맷",
            "PD/디자이너", "소재링크", "광고비 (KRW)", "노출", "클릭", "전환수", "ThruPlay"]
    d = pd.read_parquet(PARQUET, columns=cols).fillna("")
    for c in ["광고비 (KRW)", "노출", "클릭", "전환수", "ThruPlay"]:
        d[c] = pd.to_numeric(d[c], errors="coerce").fillna(0)

    # --- 기존 대시보드(load_data)와 같은 정리 규칙 ---
    code = d["제품코드"].astype(str).str.strip().str.normalize("NFC")
    valid = code.str.match(r"^[A-Za-z]+[가-힣]$").fillna(False) | code.isin(code2grp)
    code = code.where(valid, "")
    d = d[~code.str.startswith("PC")].copy()          # 팝콘(제과) 제외
    code = code.loc[d.index]
    grp = code.map(code2grp).fillna("(기타)")
    jd = d["캠페인명"].astype(str).str.contains("쫀득|쫀바", regex=True, na=False)
    grp = grp.where(~((grp == "(기타)") & jd), "쫀득바")
    d["제품군"] = grp
    d["광고목적"] = d["광고목적"].astype(str).str.strip().replace({"": "전환", "nan": "전환", "None": "전환"})
    d["매체"] = d["매체"].map(MEDIA)
    d = d[d["매체"].notna()]

    # --- 소재명 통일 (매체 무관 같은 소재 합치기용) ---
    # 틱톡 앞 숫자 ID(7720…_), 끝 확장자(.mp4/.mov), 자모분리(NFD)를 정리
    name = (d["소재명"].astype(str).str.normalize("NFC").str.replace("\u200b", "", regex=False).str.strip()
            .str.replace(r"^\d{15,}_", "", regex=True)
            .str.replace(r"\.(mp4|mov|m4v)$", "", regex=True, case=False))
    d["소재명"] = name

    # --- 소재 속성표 (소재명별 광고비가 가장 큰 행 기준) ---
    attr_cols = ["제품군", "스킴명", "대분류 포맷", "PD/디자이너", "제작월", "소재링크"]
    link_any = d[d["소재링크"] != ""].drop_duplicates("소재명").set_index("소재명")["소재링크"]
    attrs = d.sort_values("광고비 (KRW)", ascending=False).drop_duplicates("소재명").set_index("소재명")[attr_cols]
    attrs["소재링크"] = link_any.reindex(attrs.index).fillna("")
    names = attrs.index.tolist()
    idx = {n: i for i, n in enumerate(names)}

    # --- 날짜×매체×목적×소재 단위로 미리 합산 (행 수 축소) ---
    g = (d.groupby(["날짜", "매체", "광고목적", "소재명"], observed=True)
           [["광고비 (KRW)", "노출", "클릭", "ThruPlay", "전환수"]].sum().reset_index())
    # 용량 절약: 날짜·매체·목적은 목록 번호로 보낸다 (화면에서 다시 풀어 씀)
    dates = sorted(g["날짜"].unique().tolist())
    didx = {v: i for i, v in enumerate(dates)}
    medias, purposes = list(MEDIA.values()), ["인지", "전환"]
    rows = [[didx[r[0]], medias.index(r[1]), purposes.index(r[2]) if r[2] in purposes else 1, idx[r[3]],
             int(round(r[4])), int(r[5]), int(r[6]), int(r[7]), int(r[8])]
            for r in g.itertuples(index=False, name=None)]
    creatives = [[n] + [str(v) for v in attrs.loc[n].tolist()] for n in names]
    return json.dumps({"dates": dates, "medias": medias, "purposes": purposes,
                       "rows": rows, "creatives": creatives, "updated": dates[-1]},
                      ensure_ascii=False, separators=(",", ":"))


try:
    payload = build_payload(os.path.getmtime(PARQUET))
except Exception as e:  # noqa: BLE001
    st.error(f"❌ 데이터를 불러오지 못했어요: `{e}`")
    st.stop()

with open(TEMPLATE, encoding="utf-8") as f:
    page = f.read().replace("/*__DATA__*/null", payload.replace("</", "<\\/"))
# st.iframe(신버전) 우선, 없으면 components.html(구버전, 2026-06 이후 제거 예정)
if hasattr(st, "iframe"):
    st.iframe(page, height=1150)
else:
    components.html(page, height=1150, scrolling=True)
