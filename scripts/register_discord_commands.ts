import { RANK_TIERS } from "../lib/discord/rankRolePolicy";

/**
 * 슬래시 커맨드와 사용자 우클릭 메뉴를 글로벌 등록하는 일회성 CLI 스크립트입니다.
 * 
 * 사용법:
 * npx tsx --env-file=.env.local scripts/register_discord_commands.ts
 *
 * 슬래시 명령 앱은 커뮤니티 검토·웹훅용 앱과 다르다. Vercel의 DISCORD_BOT_TOKEN은 검토용 앱 토큰이므로
 * 명령 앱 값은 DISCORD_COMMAND_APPLICATION_ID / DISCORD_COMMAND_BOT_TOKEN으로 따로 둔다.
 */

const APPLICATION_ID = process.env.DISCORD_COMMAND_APPLICATION_ID || process.env.DISCORD_APPLICATION_ID;
const BOT_TOKEN = process.env.DISCORD_COMMAND_BOT_TOKEN;

const COMMANDS = [
  {
    name: "연동",
    description: "디스코드 계정과 배틀그라운드 닉네임을 연동하고 나에게만 결과를 표시합니다.",
    options: [
      {
        name: "nickname",
        description: "배틀그라운드 인게임 닉네임 (2글자 이상 입력 시 저장된 플레이어 추천)",
        type: 3, // STRING
        required: true,
        autocomplete: true,
      },
      {
        name: "platform",
        description: "플랫폼 (기본값: steam)",
        type: 3, // STRING
        required: false,
        choices: [
          { name: "Steam (스팀)", value: "steam" },
          { name: "Kakao (카카오)", value: "kakao" },
        ],
      },
    ],
  },
  {
    name: "연동해제",
    description: "디스코드 계정과 배틀그라운드 닉네임의 연동을 해제하고 나에게만 결과를 표시합니다.",
  },
  {
    name: "전적",
    description: "저장된 시즌 전적 또는 최근 저장 경기 요약을 채널에 공개합니다.",
    options: [
      {
        name: "nickname",
        description: "조회할 닉네임 (미입력 시 연동된 계정 또는 서버 별명으로 자동 조회)",
        type: 3, // STRING
        required: false,
        autocomplete: true,
      },
      {
        name: "platform",
        description: "조회 플랫폼 (직접 지정 우선, 미입력 시 연동 플랫폼 또는 steam)",
        type: 3, // STRING
        required: false,
        choices: [
          { name: "Steam (스팀)", value: "steam" },
          { name: "Kakao (카카오)", value: "kakao" },
        ],
      },
    ],
  },
  {
    name: "방금판",
    description: "최신 저장 경기 1건의 성적과 교전 지표를 채널에 공개합니다.",
    options: [
      {
        name: "nickname",
        description: "조회할 닉네임 (미입력 시 연동된 계정 또는 서버 별명으로 자동 조회)",
        type: 3, // STRING
        required: false,
        autocomplete: true,
      },
      {
        name: "platform",
        description: "조회 플랫폼 (직접 지정 우선, 미입력 시 연동 플랫폼 또는 steam)",
        type: 3, // STRING
        required: false,
        choices: [
          { name: "Steam (스팀)", value: "steam" },
          { name: "Kakao (카카오)", value: "kakao" },
        ],
      },
    ],
  },
  {
    name: "비교",
    description: "두 플레이어의 저장 시즌 전적을 같은 모드로 비교해 채널에 공개합니다.",
    options: [
      {
        name: "nickname1",
        description: "첫 번째 플레이어 닉네임",
        type: 3, // STRING
        required: true,
        autocomplete: true,
      },
      {
        name: "nickname2",
        description: "두 번째 플레이어 닉네임",
        type: 3, // STRING
        required: true,
        autocomplete: true,
      },
      {
        name: "mode",
        description: "비교 모드 (기본값: squad)",
        type: 3, // STRING
        required: false,
        choices: [
          { name: "스쿼드", value: "squad" },
          { name: "듀오", value: "duo" },
          { name: "솔로", value: "solo" },
        ],
      },
      {
        name: "type",
        description: "경기 유형 (기본값: 일반전)",
        type: 3, // STRING
        required: false,
        choices: [
          { name: "일반전", value: "normal" },
          { name: "경쟁전", value: "ranked" },
        ],
      },
      {
        name: "platform",
        description: "두 플레이어의 조회 플랫폼 (미입력 시 추천 선택값의 플랫폼 또는 steam)",
        type: 3, // STRING
        required: false,
        choices: [
          { name: "Steam (스팀)", value: "steam" },
          { name: "Kakao (카카오)", value: "kakao" },
        ],
      },
    ],
  },
  {
    name: "서버참여",
    description: "이 서버 리더보드에 내 PUBG 닉네임과 경쟁전 RP를 공개하는 데 동의합니다.",
    integration_types: [0],
    contexts: [0],
  },
  {
    name: "서버철회",
    description: "이 서버에서 내 BGMS 봇 참여 동의를 철회합니다.",
    integration_types: [0],
    contexts: [0],
  },
  {
    name: "리더보드",
    description: "서버 참가자의 현재 시즌 경쟁전 RP 상위 10명을 표시합니다.",
    integration_types: [0],
    contexts: [0],
  },
  {
    name: "리더보드설정",
    description: "서버 리더보드의 경쟁전 모드와 사용 여부를 설정합니다.",
    default_member_permissions: "32",
    integration_types: [0],
    contexts: [0],
    options: [
      {
        name: "mode",
        description: "경쟁전 모드 (기본값 스쿼드)",
        type: 3,
        choices: [
          { name: "스쿼드", value: "squad" },
          { name: "듀오", value: "duo" },
          { name: "솔로", value: "solo" },
        ],
      },
      { name: "enabled", description: "리더보드 사용 여부 (기본값 켜기)", type: 5 },
    ],
  },
  {
    name: "랭크역할참여",
    description: "이 서버에서 내 PUBG 경쟁전 티어를 Discord 역할로 표시하는 데 동의합니다.",
    integration_types: [0],
    contexts: [0],
  },
  {
    name: "랭크역할철회",
    description: "랭크 역할 표시 동의를 철회합니다. 봇이 부여한 역할은 다음 일일 동기화에서 회수합니다.",
    integration_types: [0],
    contexts: [0],
  },
  {
    name: "랭크역할설정",
    description: "경쟁전 티어에 표시용 서버 역할을 연결하거나 해제합니다.",
    default_member_permissions: "268435456",
    integration_types: [0],
    contexts: [0],
    options: [
      { name: "tier", description: "PUBG 경쟁전 티어", type: 3, required: true,
        choices: RANK_TIERS.map((tier) => ({ name: tier, value: tier })) },
      { name: "role", description: "표시용 역할 (생략하면 연결 해제)", type: 8 },
    ],
  },
  {
    // USER 명령(서버 멤버 우클릭 → 앱)은 설명과 옵션 없이 이름만 등록한다.
    name: "전적 보기",
    type: 2,
  },
];

async function registerCommands() {
  if (!APPLICATION_ID || !BOT_TOKEN) {
    console.error("오류: DISCORD_COMMAND_APPLICATION_ID 및 DISCORD_COMMAND_BOT_TOKEN 환경변수가 필요합니다.");
    process.exit(1);
  }

  // PUT은 앱의 전역 명령 전체를 덮어쓰므로, 토큰의 앱이 지정한 앱인지 먼저 확인한다.
  const appResponse = await fetch("https://discord.com/api/v10/oauth2/applications/@me", {
    headers: { Authorization: `Bot ${BOT_TOKEN}` },
  });
  if (!appResponse.ok) {
    console.error(`토큰의 앱 정보를 확인하지 못했습니다 (${appResponse.status}).`);
    process.exit(1);
  }
  const app = await appResponse.json();
  if (app.id !== APPLICATION_ID) {
    console.error(`오류: 토큰의 앱(${app.id})이 지정한 앱 ID(${APPLICATION_ID})와 다릅니다. 등록하지 않았습니다.`);
    process.exit(1);
  }
  if (!app.interactions_endpoint_url) {
    console.warn("경고: 이 앱에는 Interactions Endpoint URL이 없어 등록해도 명령이 응답하지 않습니다.");
  }
  console.log(`대상 앱: ${app.name} (${app.id}), endpoint: ${app.interactions_endpoint_url ?? "미설정"}`);

  const url = `https://discord.com/api/v10/applications/${APPLICATION_ID}/commands`;

  console.log(`Discord 슬래시 커맨드 등록 시작 (App ID: ${APPLICATION_ID})...`);

  const response = await fetch(url, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bot ${BOT_TOKEN}`,
    },
    body: JSON.stringify(COMMANDS),
  });

  if (!response.ok) {
    console.error(`커맨드 등록 실패 (${response.status})`);
    process.exit(1);
  }

  const result = await response.json();
  console.log(`총 ${Array.isArray(result) ? result.length : 0}개 슬래시 커맨드가 성공적으로 등록되었습니다.`);
}

registerCommands().catch(() => {
  console.error("명령어 등록 요청에 실패했습니다.");
  process.exit(1);
});
