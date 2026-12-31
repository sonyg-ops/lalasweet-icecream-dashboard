/**
 * 라라스윗 빙과 대시보드 — Google Ads 소재별 성과 수집 스크립트
 *
 * 실행 위치: Google Ads → 도구 → 대량 작업 → 스크립트
 *   (계정에 로그인된 상태로 실행되므로 Developer Token·OAuth 전부 불필요)
 * 하는 일: 영상(유튜브) 광고를 소재×날짜 단위로 집계해 구글시트에 기록. "매일" 예약 실행.
 *   기기(휴대전화/태블릿/TV)로 쪼개지 않고 소계·총계 없이 깔끔한 행만 남긴다.
 *
 * 방식: 스크립트의 GAQL(AdsApp.search)은 영상 조회수 필드를 지원하지 않으므로
 *   영상 광고 객체(AdsApp.videoAds) + Stats.getViews() 로 수집한다.
 *
 * 출력: 통합RD_원본과 동일한 33컬럼 헤더로 기록 (소재명 파싱값 채움, 메타/틱톡 인지 행과 동일 형식).
 *   유튜브=인지 → 전환수·CPA는 공란, 조회수→ThruPlay, 결과당비용=광고비÷조회수.
 *   소재링크 = 유튜브 영상의 watch 링크(youtube.com/watch?v=…). 영상 ID는 GAQL로 조회.
 *   ※ 영상 ID 조회 방식은 계정마다 다를 수 있어 첫 실행 로그로 확인 필요(못 찾으면 링크만 공란, 수집은 정상).
 */

// ===== 설정 (여기 두 줄만 채우면 됨) =====
var SHEET_ID = '여기에_구글시트_ID_붙여넣기';   // 기존 통합RD 시트 ID 그대로 넣어도 됨 (탭만 새로 생김)
var TAB_NAME = 'google_raw';                    // 기록할 탭 이름 (그대로 두면 됨)

// 백필(과거 재수집)할 때만 아래 두 날짜를 'YYYY-MM-DD' 로 채운다. 평소엔 비워두면 '어제'만 수집.
var START_DATE = '';
var END_DATE   = '';
// =========================================

// 통합RD_원본과 동일한 33컬럼 헤더 (build_rd.py 의 RD_COLUMNS 순서와 동일)
var HEADER = ['날짜','매체','광고목적','캠페인명','광고그룹명','소재명',
  '제작월','채널구분','영상/이미지 구분','제품코드','광고종류','스킴명','대분류 포맷','소분류 연출',
  '배리에이션 여부','지면 유형','상세연출(소재구분)','프로젝트','파트 구분','마케터','집행시작일','본부 구분','PD/디자이너',
  '노출','클릭','CTR (%)','광고비 (KRW)','CPC (KRW)','전환수','CPA (KRW)','ThruPlay','결과당비용','소재링크'];

function main() {
  var dates = datesToCollect();          // ['2026-07-20', ...]
  var out = [];
  var newDates = {};
  dates.forEach(function (d) { newDates[d] = true; });   // 수집 대상 날짜는 (0행이어도) 시트에서 교체

  var ytLink = buildYoutubeLinkMap();    // 소재명 → 유튜브 watch 링크 (없으면 공란)

  // ── 1) 영상 광고 ──────────────────────────────────────────────
  // 2026-12-31 수정: 예전엔 계정의 "모든" 영상 광고(제과 포함, 과거 광고까지)를 날짜마다 조회한 뒤
  //   빙과만 골라서, 제과 광고가 늘어난 12월부터 30분 실행 제한에 걸려 시트에 못 쓰고 멈췄다.
  //   → 수집 기간에 노출된 광고만 가져오고, 빙과인지 "먼저" 판별한 뒤 빙과 광고만 날짜별 조회한다.
  var from = dates[0].replace(/-/g, ''), to = dates[dates.length - 1].replace(/-/g, '');
  var it;
  try {
    it = AdsApp.videoAds().forDateRange(from, to).withCondition('metrics.impressions > 0').get();
  } catch (e) {
    Logger.log('기간 필터 실패 → 전체 영상 광고 조회: ' + e);
    it = AdsApp.videoAds().get();
  }
  var adList = [], agCache = {};
  while (it.hasNext()) {
    var ad = it.next();
    var adName = ad.getName() || '';
    var adGroup = '', campaign = '';
    try {
      var ag = ad.getVideoAdGroup();
      var agId = String(ag.getId());
      if (!agCache[agId]) agCache[agId] = { name: ag.getName(), campaign: ag.getVideoCampaign().getName() };
      adGroup = agCache[agId].name; campaign = agCache[agId].campaign;
    } catch (e) {
      try { campaign = ad.getVideoCampaign().getName(); } catch (e2) {}
    }
    if (!isBingwa(campaign, adName)) continue;      // 빙과 소재만 남긴다 (제과·팝콘 등 제외)
    adList.push({ ad: ad, name: adName, adGroup: adGroup, campaign: campaign });
  }
  Logger.log('빙과 영상 광고: ' + adList.length + '개');

  for (var di = 0; di < dates.length; di++) {
    var ymd = dates[di];                 // '2026-07-20'
    var c = ymd.replace(/-/g, '');       // '20260720' (getStatsFor 형식)

    for (var ai = 0; ai < adList.length; ai++) {
      var x = adList[ai];
      var st = x.ad.getStatsFor(c, c);
      var imps = Number(st.getImpressions() || 0);
      if (imps <= 0) continue;           // 그날 노출 없는 소재는 건너뜀

      var clks  = Number(st.getClicks() || 0);
      var spend = Number(st.getCost() || 0);    // 계정 통화(KRW) 그대로
      var views = Number(st.getViews() || 0);
      var purpose = purposeOf(x.campaign);
      var convs = 0;
      if (purpose === '전환') { try { convs = Number(st.getConversions() || 0); } catch (e) {} }

      // build_rd.py 와 동일 계산 (인지: 전환수·CPA 공란, ThruPlay=조회수, 결과당비용=광고비÷조회수)
      var ctr        = imps > 0 ? Math.round(clks / imps * 100 * 10000) / 10000 : 0;
      var cpc        = clks > 0 ? Math.round(spend / clks) : 0;
      var resultCost = (purpose === '인지' && views > 0) ? Math.round(spend / views) : '';
      var cpa        = (purpose === '전환') ? (convs > 0 ? Math.round(spend / convs) : 0) : '';
      var parsed     = parseAdName(x.name);      // 소재명 파싱 17컬럼

      out.push(
        [ymd, 'YouTube', purpose, x.campaign, x.adGroup, x.name]
          .concat(parsed)
          .concat([imps, clks, ctr, spend, cpc, convs, cpa, views, resultCost, ytLink[x.name] || ''])
      );
    }
  }

  // ── 2) 실적 최대화(Performance Max) 캠페인 ─────────────────────
  // 영상 광고 목록(videoAds)에 안 잡히는 유형 → 캠페인×날짜 단위 리포트로 수집 (소재 구분 없음).
  out = out.concat(collectPmax(dates[0], dates[dates.length - 1]));

  writeToSheet(out, newDates);
  Logger.log('수집 완료: ' + out.length + '행 (' + dates.length + '일)');
}

// 캠페인명에 '전환'이 있으면 전환광고, 아니면 인지광고
function purposeOf(campaign) {
  return (campaign || '').indexOf('전환') !== -1 ? '전환' : '인지';
}

function collectPmax(start, end) {
  var rows = [];
  try {
    var q = AdsApp.search(
      "SELECT segments.date, campaign.name, metrics.impressions, metrics.clicks, metrics.cost_micros, " +
      "metrics.conversions FROM campaign " +
      "WHERE campaign.advertising_channel_type = 'PERFORMANCE_MAX' " +
      "AND segments.date BETWEEN '" + start + "' AND '" + end + "'");
    while (q.hasNext()) {
      var r = q.next();
      var name = r.campaign.name || '';
      if (!isBingwa(name, '')) continue;
      var imps = Number(r.metrics.impressions || 0);
      if (imps <= 0) continue;
      var clks = Number(r.metrics.clicks || 0);
      var spend = Math.round(Number(r.metrics.costMicros || 0) / 1e6);
      var convs = Math.round(Number(r.metrics.conversions || 0) * 100) / 100;
      var views = 0;                    // 실적최대화는 조회수 지표 없음
      var purpose = purposeOf(name);
      var ctr = imps > 0 ? Math.round(clks / imps * 100 * 10000) / 10000 : 0;
      var cpc = clks > 0 ? Math.round(spend / clks) : 0;
      var cpa = purpose === '전환' ? (convs > 0 ? Math.round(spend / convs) : 0) : '';
      var resultCost = (purpose === '인지' && views > 0) ? Math.round(spend / views) : '';
      // 소재명 자리에 캠페인명을 넣어 대시보드 소재별 표에서도 한 줄로 보이게 함
      rows.push([r.segments.date, 'YouTube', purpose, name, '(실적최대화)', name]
        .concat(parseAdName(''))
        .concat([imps, clks, ctr, spend, cpc, convs, cpa, views, resultCost, '']));
    }
    Logger.log('실적최대화 캠페인: ' + rows.length + '행');
  } catch (e) {
    Logger.log('실적최대화 수집 실패(영상 광고 수집은 정상 진행): ' + e);
  }
  return rows;
}

// ===== 소재명(ad name) → 유튜브 watch 링크 =====
// 영상 광고가 참조하는 유튜브 영상 ID를 GAQL로 찾아 watch 링크를 만든다.
//  1) asset 리소스에서 (asset 리소스명 → 유튜브 영상 ID) 사전을 만들고,
//  2) ad_group_ad 에서 (소재명 → 그 소재의 영상 asset) 을 찾아 1)로 영상 ID를 해석한다.
// ※ 계정/광고형식에 따라 필드가 달라 못 찾을 수 있음. 실패해도 빈 맵을 반환(수집은 정상).
function buildYoutubeLinkMap() {
  var map = {};      // 소재명 → watch URL
  try {
    // 1) asset 리소스명 → 유튜브 영상 ID
    var assetVid = {};
    var arows = AdsApp.search(
      "SELECT asset.resource_name, asset.youtube_video_asset.youtube_video_id " +
      "FROM asset WHERE asset.type = 'YOUTUBE_VIDEO'");
    while (arows.hasNext()) {
      var a = arows.next();
      var rn = a.asset && a.asset.resourceName;
      var vid = a.asset && a.asset.youtubeVideoAsset && a.asset.youtubeVideoAsset.youtubeVideoId;
      if (rn && vid) { assetVid[rn] = vid; }
    }
    // 2) 소재명 → 영상 asset → 영상 ID → watch URL
    var grows = AdsApp.search(
      "SELECT ad_group_ad.ad.name, ad_group_ad.ad.video_responsive_ad.videos " +
      "FROM ad_group_ad " +
      "WHERE ad_group_ad.ad.type = 'VIDEO_RESPONSIVE_AD'");
    while (grows.hasNext()) {
      var g = grows.next();
      var ad = g.adGroupAd && g.adGroupAd.ad;
      if (!ad || !ad.name) { continue; }
      var vids = ad.videoResponsiveAd && ad.videoResponsiveAd.videos;
      if (!vids || !vids.length) { continue; }
      for (var i = 0; i < vids.length; i++) {
        var vid2 = assetVid[vids[i].asset];
        if (vid2) { map[ad.name] = 'https://www.youtube.com/watch?v=' + vid2; break; }
      }
    }
    Logger.log('유튜브 링크 매핑: ' + Object.keys(map).length + '개 소재');
  } catch (e) {
    Logger.log('유튜브 링크 매핑 실패(수집은 계속): ' + e);
  }
  return map;
}

function datesToCollect() {
  if (START_DATE && END_DATE) {
    var list = [];
    var d = new Date(START_DATE + 'T00:00:00Z');
    var e = new Date(END_DATE + 'T00:00:00Z');
    while (d.getTime() <= e.getTime()) {
      list.push(Utilities.formatDate(d, 'GMT', 'yyyy-MM-dd'));
      d = new Date(d.getTime() + 86400000);
    }
    return list;
  }
  // 평소: 계정 시간대 기준 '어제' 하루
  var tz = AdsApp.currentAccount().getTimeZone();
  var y = new Date(new Date().getTime() - 86400000);
  return [Utilities.formatDate(y, tz, 'yyyy-MM-dd')];
}

function writeToSheet(newRows, newDates) {
  var ss = SpreadsheetApp.openById(SHEET_ID);
  var sheet = ss.getSheetByName(TAB_NAME) || ss.insertSheet(TAB_NAME);

  // 이번에 다시 수집한 날짜의 기존 행은 지우고 최신본으로 교체 (재실행해도 중복 안 쌓임)
  // ※ 시트가 'YYYY-MM-DD' 를 날짜값으로 바꿔 저장하면 getValues()는 Date 객체를 돌려준다.
  //   String(Date) 는 'Sun Aug 31 2026 00:00:00 GMT+0900' 이라 newDates 키('2026-08-31')와
  //   절대 안 맞고, 그러면 기존 행이 안 지워져 재실행마다 중복 행이 쌓인다. → 문자열로 정규화.
  var tz = ss.getSpreadsheetTimeZone();
  var keep = [];
  var data = sheet.getDataRange().getValues();
  for (var i = 1; i < data.length; i++) {            // 0행 = 헤더
    var d = toYmd(data[i][0], tz);
    if (d && !newDates[d]) keep.push(data[i]);
  }

  var all = [HEADER].concat(keep).concat(newRows);
  sheet.clearContents();
  sheet.getRange(1, 1, all.length, HEADER.length).setValues(all);
}

// 시트의 날짜 셀(문자열 또는 Date) → 'YYYY-MM-DD' 문자열
function toYmd(v, tz) {
  if (v instanceof Date) return Utilities.formatDate(v, tz, 'yyyy-MM-dd');
  return String(v == null ? '' : v).trim();
}

// ===== 소재명 파싱 (build_rd.py 의 parse_ad_name 과 동일 규칙) =====
// 반환: 17개 값 배열 (제작월,채널구분,영상/이미지 구분,제품코드,광고종류,스킴명,대분류 포맷,
//        소분류 연출,배리에이션 여부,지면 유형,상세연출(소재구분),프로젝트,파트 구분,마케터,
//        집행시작일,본부 구분,PD/디자이너). 규칙 밖(띄어쓰기 이름 등)이면 전부 공란.
function parseAdName(adName) {
  var r = ['','','','','','','','','','','','','','','','',''];   // 17개
  if (!adName) return r;
  var b = adName.indexOf('[');
  if (b === -1) return parseSpacedName(adName, r);   // 구글애즈가 특수문자를 공백치환한 형식 대응
  var p = adName.slice(b).split('_');
  if (p.length < 3) return r;
  var m = /^(\[.+?\])(.*)$/.exec(p[0]);
  if (m) { r[0] = m[1]; r[1] = m[2]; }          // 제작월, 채널구분
  if (p.length > 1) r[2] = p[1];                // 영상/이미지 구분
  if (p.length > 2) r[3] = p[2];                // 제품코드
  if (p.length > 3) r[4] = p[3];                // 광고종류
  if (p.length > 4) r[5] = p[4];                // 스킴명
  if (p.length > 5) r[6] = p[5];                // 대분류 포맷
  if (p.length > 6) r[7] = p[6];                // 소분류 연출
  if (p.length > 7) { var kl = p[7].split('.'); r[8] = kl[0]; r[9]  = kl.length > 1 ? kl.slice(1).join('.') : ''; }  // 배리에이션, 지면유형
  if (p.length > 8) { var mn = p[8].split('.'); r[10] = mn[0]; r[11] = mn.length > 1 ? mn.slice(1).join('.') : ''; } // 상세연출, 프로젝트
  if (p.length > 9)  r[12] = p[9];              // 파트 구분
  if (p.length > 10) r[13] = p[10];             // 마케터
  if (p.length > 11) r[14] = p[11];             // 집행시작일
  if (p.length > 12) r[15] = p[12];             // 본부 구분
  if (p.length > 13) r[16] = p.slice(13).join('_');  // PD/디자이너
  return r;
}

// 구글애즈가 소재명의 특수문자([ ] _ .)를 공백으로 바꾼 형식 대응 (build_rd._parse_spaced_name 과 동일)
// 예: '26 07F V JD멜 인지 ...' ← 원본 '[26.07]F_V_JD멜_인지_...'
function parseSpacedName(adName, r) {
  var t = adName.split(/\s+/).filter(function (x) { return x !== ''; });
  if (t.length < 5) return r;
  var m1 = /^(\d{2})([A-Za-z]+)$/.exec(t[1]);        // '07F' → 월 07, 채널 F
  if (!(/^\d{2}$/.test(t[0]) && m1)) return r;       // 이 패턴 아니면 공란
  r[0] = '[' + t[0] + '.' + m1[1] + ']';             // 제작월
  r[1] = m1[2];                                      // 채널구분
  r[2] = t[2];                                       // 영상/이미지 구분
  r[3] = t[3];                                       // 제품코드
  r[4] = t[4];                                       // 광고종류
  if (t.length > 5) r[5] = t[5];                     // 스킴명
  if (t.length > 6) r[6] = t[6];                     // 대분류 포맷
  if (t.length > 7) r[7] = t[7];                     // 소분류 연출
  if (t.length === 17) {                             // 표준 전체 구조일 때만 나머지
    r[8] = t[8]; r[9] = t[9]; r[10] = t[10]; r[11] = t[11];      // 배리에이션,지면유형,상세연출,프로젝트
    r[12] = t[12]; r[13] = t[13]; r[14] = t[14]; r[15] = t[15]; r[16] = t[16];  // 파트,마케터,집행,본부,PD
  }
  return r;
}

// ===== 빙과만 남기기 (scripts/meta_api.py 의 is_bingwa 와 동일 규칙) =====
// ※ 한 곳만 다름: 메타/틱톡 캠페인명은 '[빙과_복쫀바]' 처럼 '빙과'가 붙어 그대로 걸리지만,
//   구글애즈 캠페인명은 '[복쫀바] 인지광고_...' 처럼 '빙과'가 없다. 그래서 '쫀득바' 대신
//   '쫀' 으로 둬서 쫀득바·복쫀바를 모두 잡는다. (사장님 규칙: 캠페인명에 '파인트'·'쫀')
var BINGWA_CAMPAIGN_KW = ['빙과','파인트','스틱바','얼리썸머','패밀리세일','듬뿍바','딸기축제',
  '망요바','모나카','미니생초코','쫀','초코페스티벌','멜론바','젤라또','요거트바','복요파','블요바','제로바',
  '크런치봉봉','크봉','미니컵','찹쌀떡',   // 2026-12 신제품: 유튜브 캠페인명이 '[크런치봉봉] 인지광고_...' 형태라 추가
  '[초코바]','바치케'];                     // 2026-12-31 추가: '[초코바] 인지광고_...'(※'초코퐁당'=제과라 대괄호 포함), 바치케파인트
// 키워드와 별개로 반드시 수집할 캠페인 (사장님 지정, 2026-12-31)
var BINGWA_CAMPAIGNS = ['[크런치봉봉] 인지광고_조회_26.12_관심사타깃', '[미니컵] 인지광고_조회_26.12_관심사타깃_전체',
  '[바치케파인트] 인지광고_조회_26.12_관심사타깃_전체', '[쫀득바] 전환광고_실적최대화_26.08_전체',
  '[크런치봉봉] 인지광고_조회_26.12_관심사타깃 (남성)', '[초코바] 인지광고_조회_26.12_CPV목표'];
var BINGWA_AD_CODES = ['BA망','CO바','P혼','ZB귤','ZB파','제로바','BA딸','BA옥','BA혼','JD망','JD멜','JD복','JD그사','MB바','M우','M팥'];   // JD=쫀득 계열(멜·망·복)
var BINGWA_PRODUCT_CODES = ['P혼','P망','P요','P복','P바','P바치','P초','P말','P오','P우','P치','P애','P고',
  'P골','PT초떡','PT셋','PT바치케','BB초','BB바','BB혼','BB말','CB바','MP바','MP셋','MP초','MP요딸','CH바','JD사','JD셋'];   // 2026-12 신제품 코드

function productCode(adName) {
  if (!adName || adName.charAt(0) !== '[') return '';
  var parts = adName.split('_');
  return parts.length > 2 ? parts[2] : '';
}
function containsAny(arr, s) {
  for (var i = 0; i < arr.length; i++) { if (s.indexOf(arr[i]) !== -1) return true; }
  return false;
}
function isBingwa(campaign, adName) {
  var c = campaign || '', a = adName || '';
  if (BINGWA_CAMPAIGNS.indexOf(c.trim()) !== -1) return true;
  if (containsAny(BINGWA_CAMPAIGN_KW, c)) return true;
  if (containsAny(BINGWA_AD_CODES, a)) return true;
  if (BINGWA_PRODUCT_CODES.indexOf(productCode(a)) !== -1) return true;
  if (a.indexOf('C혼') !== -1 && a.indexOf('PC혼') === -1) return true;   // C혼=빙과, PC혼=팝콘 제외
  return false;
}
