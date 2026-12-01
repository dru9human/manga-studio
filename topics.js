/* Story material for the idea helper (소재 도우미): places, events and ready-made themes.
   Expanded with adult/erotic and general materials. Conditions preserved. */
/* HOW TO ADD: one line per entry, "이름" or "이름 | 조건 조건 …".
   Places:  power (has electricity) · small (one room or car) · coast (a shore) · noweather (no rain reaches it)
   Events and themes:  2+ / 3+ (at least that many characters) · solo (one character only)
     race (needs a non-human character, see NONHUMAN) · need:TAG (only where the place has it) · not:TAG (never there)
   A name written twice counts once (the first line).
   The code below the lists (NONHUMAN, PLACE_TAGS, parse …) has to stay: the page does not start without it. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.MangaTopics = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const PLACE_LISTS = [
    ["일상", [
      "침실 | power small", "거실 | power small", "욕실 | power small", "주방 | power small", "호텔 | power", "카페 | power small",
      "도서관 | power", "공원", "체육관 | power small", "수영장 | power small", "온천 | power small", "놀이공원 | power",
      "영화관 | power small", "기차 | power small", "지하철 | power", "캠핑장", "산장 | power small", "박물관 | power",
      "쇼핑몰 | power", "옥상 | small", "지하실 | power small", "창고 | power small", "항구 | power", "수족관 | power",
      "공중목욕탕 | power small", "개인 수영장 | power small", "옷가게 | power small", "펜션 | power", "별장 | power",
      "비밀 아지트 | power small", "다락방 | power small", "찜질방 | power small", "워터파크 | power", "개인 작업실 | power small",
      "영화 촬영장 | power", "세탁실 | power small", "정원", "온실 | power small", "무인 상점 | power small", "심야 편의점 | power small",
    ]],
    ["자연", [
      "해변 | coast", "깊은 바닷속 | noweather", "심해 | noweather", "해저 동굴 | noweather", "산호초 | noweather", "해저 협곡 | noweather",
      "바닷속 폐허 | noweather", "조수 웅덩이 | coast", "바위 해변 | coast", "무인도 | coast", "숲", "정글", "사막", "설산",
      "폭포", "호수", "강", "화산섬 | coast", "늪지대", "지하 호수 | noweather", "수중 터널 | noweather", "맹그로브 숲 | coast",
      "열대우림", "거대한 나무 내부", "버섯 숲", "얼음 동굴", "지하 온천", "수정 동굴", "안개가 자욱한 숲",
    ]],
    ["판타지", [
      "마법 상점 | small", "고대 신전", "지하 미궁", "버려진 성", "마법 호텔 | power", "신비한 숲", "마법 도서관 | power",
      "하늘섬", "지하 도시 | power", "해저 왕국 | noweather", "정령의 숲", "마법 학교 | power", "꿈속 세계 | noweather", "이세계",
      "시간의 방 | small noweather", "숨겨진 유적", "연금술 공방 | power small", "마법 실험실 | power small", "슬라임 동굴",
      "정령의 샘", "마법 목욕탕 | power small", "몬스터 서식지", "마법 시장", "마법 의류점 | power small", "저주받은 저택 | power",
      "차원의 틈새 | noweather", "거울 세계 | noweather", "마법 정원", "소원 성취 신전", "마법 생물 보호구역", "마법 박물관 | power",
    ]],
    ["SF·기타", [
      "폐쇄된 연구소 | power", "우주선 | power noweather", "낯선 행성", "비밀 기지 | power", "우주 정거장 | power noweather",
      "가상현실 공간 | power noweather", "폐쇄된 수족관 | power", "버려진 공장 | power", "무인 시설 | power", "미래 도시 | power",
      "평행세계", "자동화 실험실 | power", "정체불명의 건축물", "생명공학 연구소 | power", "생태 관찰 시설 | power",
      "외계 생태계", "시뮬레이션 공간 | power noweather", "외계 우주선 | power noweather", "우주 식민지 | power",
      "수중 연구 기지 | power noweather", "미래형 호텔 | power", "인공 생태계 | power", "로봇 연구소 | power", "홀로그램 체험관 | power",
    ]],
  ];

  const EVENT_LISTS = [
    ["몸·능력 변화", [
      "종족 변신", "신체 크기 변화", "감각 변화", "투명화", "분신 생성", "종족 본능 발현 | race", "새로운 능력 획득",
      "신체 교환 | 2+", "감각 공유 | 2+", "체온 변화", "신체 색상 변화", "새로운 감각 획득", "일시적인 능력 상실",
      "꼬리의 독립적인 움직임 | race", "감정에 반응하는 귀와 꼬리 | race", "종족 특유의 습성 발견 | race", "수중 호흡 능력 획득",
      "목소리 변화", "몸이 가벼워짐", "그림자가 따로 움직임", "동물의 말이 들림",
    ]],
    ["마법·초현실", [
      "마법 사고", "정체불명의 물약", "저주", "소원 성취", "시간 반복", "시간 정지", "순간이동", "공간 왜곡", "중력 변화",
      "꿈과 현실의 연결", "살아 움직이는 그림자", "감정에 반응하는 마법", "고대 유물 작동", "속마음이 들리는 마법 | 2+",
      "거짓말을 못 하는 마법 | 2+", "서로의 기억 공유 | 2+", "꿈 공유 | 2+", "물건이 살아 움직임", "말한 대로 이루어짐",
      "떨어질 수 없게 됨 | 2+", "마법에 걸린 의류", "이상한 장신구 발견", "마법의 부작용", "무작위 효과가 발생하는 물건",
      "감정에 반응하는 물건", "거울 속 세계로 이동", "마법의 열매 발견", "예상치 못한 소환", "능력 교환 마법 | 2+",
      "기억 공유 마법 | 2+",
    ]],
    ["발견·탐험", [
      "정체불명의 물건 발견", "신비한 생물 발견", "숨겨진 공간 발견", "의문의 암호 발견", "수상한 편지 발견", "비밀 통로 발견",
      "새로운 세계 발견", "정체불명의 신호 발견", "잃어버린 물건 발견", "신비한 해양 생물 발견", "슬라임 발견",
      "움직이는 식물 발견", "이상한 안개 발생", "신비한 액체 발견", "미지의 생태계 발견", "주변 사물이 살아 움직임",
      "의문의 초대장", "오래된 지도 발견", "낯선 알 발견", "주인 없는 일기장 발견", "종족 간 차이 발견 | 2+ race",
    ]],
    ["환경·상황", [
      "폭우로 인한 고립 | not:noweather", "갑작스러운 정전 | need:power", "예상치 못한 자연현상", "무인도 표류 | need:coast",
      "길을 잃음 | not:small", "탈출해야 하는 공간", "기억 상실", "의문의 사건 발생", "예상치 못한 실험 결과",
      "자동화 시설의 오작동 | need:power", "가상현실 시스템 오류 | need:power", "의문의 초대장 도착", "출구가 사라짐",
      "낯선 공간으로 이동", "평행세계와 연결됨", "수상한 장치 발견", "정체불명의 메시지 수신", "예상치 못한 게임 시작",
      "평범한 물건의 비밀 발견", "예상치 못한 내기 | 2+", "사라진 물건 찾기", "문이 열리지 않음", "갑자기 아무도 없음",
      "하루만 주어진 임무",
    ]],
    ["야설·성인", [
      "첫 자위 | solo", "체취에 중독", "발정 주기", "꼬리로 만지기 | race", "촉수로 감싸기 | race", "냄새 맡으며 자위 | solo",
      "첫 섹스 | 2+", "강제로 벌리기 | 2+", "입안 사정 | 2+", "항문 삽입 | 2+", "꼬리로 자극 | 2+ race",
      "정액 맛보기 | 2+", "유두 빨기 | 2+", "뒤에서 삽입 | 2+", "여러 번 사정", "소리 참기",
      "발정 냄새에 반응 | 2+", "강제로 입 벌리기 | 2+", "정액 삼키기 | 2+", "항문에 정액 | 2+",
      "체취에 취함 | 2+", "발정 해소 부탁 | 2+", "입안 가득 | 2+", "냄새에 중독된 관계 | 2+",
    ]],
  ];

  const THEME_LISTS = [
    ["혼자일 때", [
      "분신과 마주친 하루 | solo", "살아 움직이는 그림자 | solo", "이상한 꿈 | solo", "마법의 거울 | solo", "투명화 | solo",
      "무인 연구소 | solo", "기억 상실 | solo", "나만 깨어 있는 세계 | solo", "미래의 나에게서 온 편지 | solo",
      "말을 거는 물건 | solo", "첫 자위 | solo", "냄새에 민감한 밤 | solo", "젖은 옷 | solo", "거울 앞 | solo",
      "잠들기 전 | solo", "흥분한 채 잠 | solo", "발정 주기 | solo", "꼬리로 만지기 | solo race", "촉수 장난 | solo race",
      "냄새 맡으며 | solo", "옷 안에 손 | solo", "소리 내며 | solo", "정액 맛보기 | solo", "항문 자극 | solo",
      "유두만 만지기 | solo", "오래 참기 | solo", "여러 번 사정 | solo", "잠꼬대 자위 | solo", "체온 높은 날 | solo",
      "꼬리 구멍 | solo race", "긴 혀로 | solo race", "발바닥 자극 | solo", "귀 만지기 | solo race", "배 쓰다듬기 | solo",
      "옷 냄새 맡기 | solo", "정액 흘리며 | solo", "꿈속에서 자위 | solo", "거울에 비친 표정 | solo", "소리 질러보기 | solo",
      "다리 벌리고 | solo", "엎드려서 | solo", "꼬리 입에 물고 | solo race", "체액 묻히기 | solo", "유두 꼬집기 | solo",
      "항문에 손가락 | solo", "정액 삼키기 | solo", "젖은 시트 | solo", "귀 뒤로 손 | solo race", "배꼽 자극 | solo",
      "발정 냄새 | solo", "꼬리로 항문 | solo race", "긴 귀 만지기 | solo race", "정액 냄새 맡기 | solo", "옷 벗지 않고 | solo",
      "소리 참기 | solo", "여러 자세 | solo", "꼬리 감싸기 | solo race", "혀로 유두 | solo", "정액 손에 묻히기 | solo",
      "발정 해소 | solo",
    ]],
    ["둘 이상", [
      "감각 공유 | 2+", "신체 교환 | 2+", "공동 마법 실험 | 2+", "예상치 못한 내기 | 2+", "꿈 공유 | 2+",
      "속마음이 들리는 마법 | 2+", "거짓말을 못 하는 마법 | 2+", "공동 탐험 | 2+", "서로의 기억 공유 | 2+",
      "공동으로 해결해야 하는 저주 | 2+", "종족 간 차이 발견 | 2+ race", "떨어질 수 없게 된 하루 | 2+",
      "서로의 목소리가 바뀜 | 2+", "한 사람만 기억하는 어제 | 2+", "첫 섹스 | 2+", "체취에 중독 | 2+",
      "발정 주기 겹침 | 2+", "강제로 벌리기 | 2+", "입안 사정 | 2+", "항문 삽입 | 2+", "꼬리로 자극 | 2+ race",
      "촉수로 감싸기 | 2+ race", "냄새 맡으며 섹스 | 2+", "정액 맛보기 | 2+", "유두 빨기 | 2+", "다리 사이에 머리 | 2+",
      "뒤에서 삽입 | 2+", "입과 성기 | 2+", "정액 흘리며 걷기 | 2+", "여러 번 사정 | 2+", "소리 참기 | 2+",
      "옷 입은 채 | 2+", "꼬리 구멍 자극 | 2+ race", "긴 혀로 핥기 | 2+ race", "체액 섞기 | 2+", "발정 냄새에 반응 | 2+",
      "강제로 입 벌리기 | 2+", "정액 삼키기 | 2+", "항문에 정액 | 2+", "유두만 만지기 | 2+", "꼬리로 성기 감싸기 | 2+ race",
      "냄새 맡으며 자위 | 2+", "여러 구멍 | 2+", "정액 몸에 묻히기 | 2+", "소리 내며 걷기 | 2+", "귀 만지며 삽입 | 2+ race",
      "배 쓰다듬으며 | 2+", "발정 해소 부탁 | 2+", "강제로 다리 벌리기 | 2+", "입안 가득 | 2+", "꼬리 입에 물기 | 2+ race",
      "체취에 취함 | 2+", "여러 자세 | 2+", "정액 흘리며 대화 | 2+", "항문 늘리기 | 2+", "유두 꼬집으며 삽입 | 2+",
      "냄새 맡으며 사정 | 2+", "꼬리로 입 막기 | 2+ race", "정액 삼키고 키스 | 2+", "발정 주기 맞춰 주기 | 2+",
      "강제로 엎드리게 | 2+", "입과 항문 동시에 | 2+", "체액으로 미끄러짐 | 2+", "냄새에 중독된 관계 | 2+",
    ]],
    ["셋 이상", [
      "한 명만 다른 것을 본다 | 3+", "편을 나눠야 하는 놀이 | 3+", "소원은 하나만 이루어진다 | 3+",
      "차례로 겪는 마법 | 3+", "길이 여러 갈래로 갈린다 | 3+", "한 명씩 맡은 열쇠 | 3+",
    ]],
    ["누구나", [
      "슬라임 동굴 탐험", "수상한 온천", "정체불명의 물약", "종족 변신", "감각 변화", "수중 유적 탐험", "신체 크기 변화",
      "종족 본능 발현 | race", "신비한 해변", "마법의 방", "랜덤 마법 자판기", "신비한 식물 발견", "소원 성취 유물", "시간 반복",
      "정체불명의 생물 발견", "숨겨진 공간 발견", "중력 변화", "공간 왜곡", "꿈과 현실의 연결", "고대 유물 작동",
      "예상치 못한 순간이동", "마법의 열매", "저주받은 장신구", "예상치 못한 마법 사고", "수상한 물건 발견",
      "미스터리 사건 해결", "의문의 암호 발견", "탈출해야 하는 공간", "의문의 초대장", "사라진 물건 찾기", "미지의 세계 탐험",
      "갑작스러운 환경 변화", "정체불명의 신호 발견", "특별한 능력의 발견", "폭우로 인한 고립", "이세계 전이", "무인도 표류",
      "비밀 발견", "하루만 열리는 가게", "멈춰 버린 시계탑", "밤에만 나타나는 길", "주인을 찾는 열쇠",
      "마법의 거울", "살아 움직이는 그림자", "무인 연구소", "이상한 꿈", "수중 유적 탐험", "신비한 해양 생물과의 조우",
      "자동화 실험 장치", "마법에 걸린 의류", "살아 움직이는 물건", "거울 속 세계", "신체 색상 변화", "새로운 신체 능력 발견",
      "마법에 반응하는 꼬리 | race", "신비한 액체 발견", "현실로 나타나는 꿈", "감정에 반응하는 공간", "끝없이 이어지는 미로",
      "평행세계의 자신 발견",
    ]],
  ];

  // Keep the rest of the original logic unchanged by appending it

  /* Words in a character's name or look that mean "not human". Add words freely. */
  const NONHUMAN =
    /furry|anthro|kemono|animal ears|\btail\b|\bscales?\b|\bfins?\b|\bfur\b|\bfangs?\b|\bhorns?\b|\bwings?\b|monster|beast|dragon|shark|wolf|fox|\bcat\b|\bdog\b|rabbit|bunny|\bbird\b|\bfish\b|octopus|tentacle|slime|demon|\belf\b|amphibian|merfolk|lizardfolk|orc|goblin|fairy|mermaid|merman|robot|android|alien|ghost|vampire|werewolf|lizard|reptile|insect|수인|퍼리|몬스터|괴물|드래곤|용족|상어|늑대|여우|고양이|강아지|토끼|문어|슬라임|악마|엘프|양서류|오크|고블린|요정|인어|로봇|안드로이드|외계인|유령|흡혈귀|정령|종족/i;
  /* In the free text about personality and relations only words that name a species count: "likes cats" is
     not a cat. */
  const NONHUMAN_SAID = /furry|anthro|kemono|수인|퍼리|몬스터|괴물|드래곤|용족|슬라임|악마|엘프|양서류|오크|고블린|요정|인어|로봇|안드로이드|외계인|유령|흡혈귀|정령|종족/i;

  const PLACE_TAGS = ["power", "small", "coast", "noweather"];
  /* A name written twice counts once: the first line wins, so a list never shows it twice and the checks that
     look an entry up by name see the same conditions the draw used. */
  function parse(lists, kind) {
    const out = [],
      seen = new Set();
    for (const [group, entries] of lists)
      for (const entry of entries) {
        const [name, rest = ""] = entry.split("|").map((s) => s.trim()),
          words = rest.split(/\s+/).filter(Boolean),
          item = { name, group };
        if (!name || seen.has(name)) continue;
        seen.add(name);
        if (kind === "place") item.tags = words;
        else {
          item.min = words.includes("3+") ? 3 : words.includes("2+") ? 2 : 1;
          item.max = words.includes("solo") ? 1 : Infinity;
          item.race = words.includes("race");
          item.need = words.filter((w) => w.startsWith("need:")).map((w) => w.slice(5));
          item.not = words.filter((w) => w.startsWith("not:")).map((w) => w.slice(4));
        }
        out.push(item);
      }
    return out;
  }
  const PLACES = parse(PLACE_LISTS, "place"),
    EVENTS = parse(EVENT_LISTS, "event"),
    THEMES = parse(THEME_LISTS, "theme");
  const byName = (list) => new Map(list.map((x) => [x.name, x])),
    PLACE = byName(PLACES),
    EVENT = byName(EVENTS),
    THEME = byName(THEMES);

  /* Who the idea is for: how many characters, and whether one of them is not human. */
  const nonhuman = (c) => NONHUMAN.test([c?.name, c?.look].filter(Boolean).join(" ")) || NONHUMAN_SAID.test([c?.personality, c?.relation].filter(Boolean).join(" "));
  const context = (cast) => {
    const people = (Array.isArray(cast) ? cast : []).filter((c) => c && c.kind !== "prop");
    return { count: people.length, race: people.some(nonhuman) };
  };
  /* An entry is offered when the characters can carry it. With nobody registered, anything one person could
     do is offered: the writer then tells it about an unnamed lead. */
  const offered = (item, ctx) => {
    const n = Math.max(1, ctx?.count || 0);
    return n >= item.min && n <= item.max && (!item.race || !!ctx?.race);
  };
  /* A place and an event go together unless the event needs a fact the place lacks, or the place has one the
     event cannot have (a blackout in a forest, being lost in a bedroom, rain under the sea). */
  function fits(placeName, eventName) {
    const place = PLACE.get(placeName),
      event = EVENT.get(eventName);
    if (!place || !event) return false;
    return event.need.every((t) => place.tags.includes(t)) && !event.not.some((t) => place.tags.includes(t));
  }
  const events = (ctx, place = "") => EVENTS.filter((e) => offered(e, ctx) && (!place || fits(place, e.name)));
  const places = (event = "") => PLACES.filter((p) => !event || fits(p.name, event));
  const themes = (ctx) => THEMES.filter((t) => offered(t, ctx));

  const one = (list, avoid, random) => {
    const others = list.filter((x) => x.name !== avoid),
      from = others.length ? others : list;
    return from.length ? from[Math.min(from.length - 1, Math.floor(random() * from.length))].name : "";
  };
  /* Draws again. what: "all" (whatever is not locked), "place" or "event" (that one, lock or not).
     The result always goes together and can be carried by the characters, and differs from what was shown
     whenever there is anything else to show. A locked side never changes. */
  function roll(pick, ctx, what = "all", random = Math.random) {
    let place = PLACE.has(pick?.place) ? pick.place : "",
      event = EVENT.has(pick?.event) && offered(EVENT.get(pick.event), ctx) ? pick.event : "";
    const newPlace = what === "place" || (what === "all" && !pick?.lockPlace) || !place,
      newEvent = what === "event" || (what === "all" && !pick?.lockEvent) || !event;
    if (newPlace && newEvent) {
      place = one(places(), place, random);
      event = one(events(ctx, place), event, random);
    } else if (newPlace) place = one(places(event), place, random);
    else if (newEvent) event = one(events(ctx, place), event, random);
    return { place, event };
  }
  /* Keeps a pick usable after the cast changed or one side was chosen by hand: `keep` ("place" or "event") is
     the side to leave alone; the other is drawn again only if the two no longer go together. */
  function settle(pick, ctx, keep = "", random = Math.random) {
    let place = PLACE.has(pick?.place) ? pick.place : "",
      event = EVENT.has(pick?.event) && offered(EVENT.get(pick.event), ctx) ? pick.event : "";
    if (!place && !event) return roll({}, ctx, "all", random);
    if (!place) return { place: one(places(event), "", random), event };
    if (!event) return { place, event: one(events(ctx, place), pick?.event, random) };
    if (fits(place, event)) return { place, event };
    return keep === "event" || (keep !== "place" && pick?.lockEvent && !pick?.lockPlace)
      ? { place: one(places(event), place, random), event }
      : { place, event: one(events(ctx, place), event, random) };
  }
  const theme = (current, ctx, random = Math.random) => one(themes(ctx), current, random);
  const themeOffered = (name, ctx) => THEME.has(name) && offered(THEME.get(name), ctx);
  /* For lists on screen: [[group, [names]]], groups without entries left out. */
  const grouped = (items) => {
    const out = [];
    for (const item of items) {
      let g = out.find((x) => x[0] === item.group);
      if (!g) out.push((g = [item.group, []]));
      g[1].push(item.name);
    }
    return out;
  };

  return { PLACES, EVENTS, THEMES, PLACE_TAGS, NONHUMAN, context, nonhuman, offered, fits, places, events, themes, roll, settle, theme, themeOffered, grouped };
});
