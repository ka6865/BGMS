import React, { useState, useEffect, useRef } from "react";
import { Box, Sparkles } from "lucide-react";
import type { PrimeParcelItem } from "@/types/crates";
import { DrawnCard, HistoryItem } from "./types";

export const getKoreanRarityName = (rarity: string) => {
  switch (rarity) {
    case "ULTIMATE": return "얼티밋";
    case "LEGENDARY": return "레전더리";
    case "EPIC": return "에픽";
    case "RARE": return "레어";
    case "SPECIAL": return "스페셜";
    case "COMMON": return "일반";
    case "ELITE": return "엘리트";
    default: return rarity;
  }
};

/**
 * 금색 카드 뒤집기 특수 인게임 연출을 재생할 핵심 성장형 무기 스킨 및 크로마 스킨 목록 판별 함수
 */
// 카드 공개 연출 길이. 축하 화면은 이 연출이 끝난 뒤에 띄운다.
export const CARD_REVEAL_EFFECT_MS = 1400;

/** 축하 화면을 띄울 카드: 얼티밋 전체와 지정한 대표 구성품 */
export function shouldShowcaseCard(card: { name: string; rarity: string }): boolean {
  return card.rarity === "ULTIMATE" || isSpecialFlipEffectItem(card.name);
}

export function isSpecialFlipEffectItem(itemName: string): boolean {
  const targetItems = [
    // 벤틀리 화물 계열
    "\"플라잉 스퍼 뮬리너 (럭셔리)\" 세단 도안",
    "\"플라잉 스퍼 뮬리너\" 세단 도안",
    "\"컨티넨탈 GTC 뮬리너\" 스포츠카 도안",
    "플라잉 스퍼 뮬리너 (럭셔리) 풀 세트 (파우더 핑크) 도안",
    // 아이브 화물 계열
    "아이브 레이 세트 도안",
    "아이브 가을 세트 도안",
    "아이브 장원영 세트 도안",
    "아이브 안유진 세트 도안",
    "아이브 이서 세트 도안",
    "아이브 리즈 세트 도안",
    // THE SQUAD 화물 계열
    "THE SQUAD 안유진 세트 도안",
    "THE SQUAD 가을 세트 도안",
    "THE SQUAD 레이 세트 도안",
    "THE SQUAD 장원영 세트 도안",
    "THE SQUAD 리즈 세트 도안",
    "THE SQUAD 이서 세트 도안",
    // 양면 스쿠나 / 주술회전 계열
    "양면 스쿠나 - 베릴 M762",
    "고죠 사토루 - M24 도안",
    "후시구로 메구미 - VSS 도안",
    "이타도리 유지 세트 도안",
    "고죠 사토루 세트 도안",
    "후시구로 메구미 세트 도안",
    "쿠기사키 노바라 세트 도안",
    "양면 스쿠나 세트 도안",
    // 옵스큐라 계열
    "옵스큐라 - Mk12",
    "타임 키퍼 - M416",
    "앱솔루트 제로 - 그로자",
    "보이드 - 프라이팬",
    // 플라밍고 플링 계열
    "핑크 플라밍고 플링 - M79",
    "블루 플라밍고 플링 - M79",
    // 상상력 풀가동 - SLR 계열
    "상상력 풀가동 - SLR (네이비 레드)",
    "상상력 풀가동 - SLR",
    // 글라시아 계열
    "글라시아 도안",
    // 징글 벨 - 미니14 계열
    "징글 벨 - 미니14 (골드 블루)",
    "징글 벨 - 미니14",
    // 네온 드림 - AUG 계열
    "네온 드림 - AUG (화이트 오렌지)",
    "네온 드림 - AUG (마젠타)",
    "네온 드림 - AUG",
    // 레스트 인 핑크 - 드라구노프 계열
    "레스트 인 핑크 - 드라구노프 (핑크 옐로우)",
    "레스트 인 핑크 - 드라구노프 (청록색)",
    "레스트 인 핑크 - 드라구노프",
    // 악마의 손길 - ACE32 계열
    "악마의 손길 - ACE32 (퍼플 푸시아)",
    "악마의 손길 - ACE32 (청록색)",
    "악마의 손길 - ACE32",
    // 라이드 오어 다이 - M249 계열
    "라이드 오어 다이 - M249 (블랙 틸)",
    "라이드 오어 다이 - M249",
    // 코스믹 칼리버 - Kar98k 계열
    "코스믹 칼리버 - Kar98k (화이트 옐로우)",
    "코스믹 칼리버 - Kar98k"
  ];
  return targetItems.includes(itemName);
}

// ----------------------------------------------------
// CrateCard Props & Component
// ----------------------------------------------------
interface CrateCardProps {
  card: DrawnCard;
  isRevealed: boolean;
  onClick: () => void;
  getRarityBadgeStyle: (rarity: string) => string;
  getCardBorderGlow: (rarity: string, isBonus: boolean) => string;
}

export function CrateCard({ card, isRevealed, onClick, getRarityBadgeStyle, getCardBorderGlow }: CrateCardProps) {
  const [imageError, setImageError] = useState(false);
  const [bonusImageError, setBonusImageError] = useState(false);
  
  // 특수 카드 뒤집기 연출용 로컬 상태
  const [isAnimating, setIsAnimating] = useState(false);
  const [particles, setParticles] = useState<{ x: number; y: number; delay: number; duration: number }[]>([]);
  
  const wasRevealed = useRef(isRevealed);

  // 얼티밋은 인게임처럼 붉은 연출, 레전더리와 지정된 대표 구성품은 금색 연출을 쓴다.
  const isUltimate = card.rarity === "ULTIMATE";
  const flipEffectTone: "red" | "gold" | null = isUltimate
    ? "red"
    : card.rarity === "LEGENDARY" || isSpecialFlipEffectItem(card.name)
      ? "gold"
      : null;

  useEffect(() => {
    // 카드가 뒤집히기 시작하고, 연출 대상인 경우에만 이펙트 구동
    if (isRevealed && !wasRevealed.current && flipEffectTone) {
      setIsAnimating(true);
      
      // 약 15개의 골드 스파클 파티클의 방출 방향과 시간차 난수 계산
      const newParticles = Array.from({ length: 22 }).map(() => {
        const angle = Math.random() * Math.PI * 2;
        const velocity = 80 + Math.random() * 90; // 비산 거리 (px)
        const x = Math.cos(angle) * velocity;
        const y = Math.sin(angle) * velocity;
        const delay = Math.random() * 0.12; // 미세 시간차 (s)
        const duration = 0.8 + Math.random() * 0.4; // 지속 시간 (s)
        return { x, y, delay, duration };
      });
      setParticles(newParticles);

      const timer = setTimeout(() => {
        setIsAnimating(false);
      }, CARD_REVEAL_EFFECT_MS);

      return () => clearTimeout(timer);
    }
    wasRevealed.current = isRevealed;
  }, [isRevealed, flipEffectTone]);

  // Prevent spoiler: only show rarity glowing border/shadow when revealed
  const borderGlow = isRevealed 
    ? getCardBorderGlow(card.rarity, card.isBonus ?? false) 
    : "border-slate-800 shadow-none";

  const isHighRarity = card.rarity === "LEGENDARY" || card.rarity === "ULTIMATE";
  const probabilityLabel = card.probability !== undefined ? `${parseFloat((card.probability * 100).toFixed(4))}%` : "";
  // 5열처럼 카드가 좁으면 머리줄에 등급과 확률이 함께 들어가지 않아, 확률을 그림 모서리에 따로 표시한다.
  const narrowProbability = card.probability !== undefined && card.probability > 0 && isRevealed ? (
    <span className="@[6.5rem]:hidden absolute bottom-0.5 right-0.5 whitespace-nowrap tabular-nums text-[9px] leading-none text-slate-200 font-extrabold bg-slate-950/80 px-1 py-0.5 rounded border border-slate-700/60 z-10 select-none">
      {probabilityLabel}
    </span>
  ) : null;

  return (
    <div
      onClick={onClick}
      role="button"
      tabIndex={0}
      aria-label={isRevealed ? `${card.name}, ${getKoreanRarityName(card.rarity)}` : "카드 뒤집기"}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onClick();
        }
      }}
      className={`w-full aspect-[3/4] min-h-[140px] perspective-1000 cursor-pointer group focus-visible:outline-2 focus-visible:outline-amber-400 focus-visible:outline-offset-2 rounded-xl ${
        isAnimating ? "relative z-[101]" : ""
      }`}
    >
      {/* 2단계: 광원 충격파 고리. 얼티밋은 카드 뒤로 붉은 광채가 번진다. */}
      {isAnimating && (
        <div className={`absolute top-1/2 left-1/2 w-72 h-72 rounded-full pointer-events-none animate-revealHaze z-[101] ${
          flipEffectTone === "red"
            ? "bg-[radial-gradient(circle,rgba(239,68,68,0.55)_0%,rgba(251,191,36,0.18)_45%,transparent_70%)]"
            : "bg-[radial-gradient(circle,rgba(251,191,36,0.5)_0%,rgba(245,158,11,0.15)_45%,transparent_70%)]"
        }`} />
      )}
      {isAnimating && (
        <div className={`absolute top-1/2 left-1/2 w-40 h-40 rounded-full border-4 pointer-events-none z-[102] ${
          flipEffectTone === "red" ? "border-red-400/80 animate-redShockwave" : "border-amber-400/80 animate-goldShockwave"
        }`} />
      )}

      {/* 3단계: 카드 뒤쪽에서 퍼지는 스파클 파티클 */}
      {isAnimating && particles.map((p, i) => (
        <div
          key={i}
          className={`absolute w-2 h-2 rounded-full pointer-events-none animate-particleOut z-[102] bg-gradient-to-r ${
            flipEffectTone === "red" ? "from-rose-300 via-red-500 to-red-700" : "from-amber-400 via-yellow-500 to-orange-500"
          }`}
          style={{
            left: "50%",
            top: "50%",
            "--tw-particle-x": `${p.x}px`,
            "--tw-particle-y": `${p.y}px`,
            "--tw-particle-duration": `${p.duration}s`,
            animationDelay: `${p.delay}s`,
          } as React.CSSProperties}
        />
      ))}

      <div className={`relative w-full h-full preserve-3d ${
        isAnimating 
          ? "z-[103] animate-cardRevealZoom" 
          : `transition-transform duration-500 ${isRevealed ? "" : "rotate-y-180"}`
      }`}>
        {/* 카드 앞면 (공개됨) */}
        <div className={`absolute inset-0 rounded-xl border-2 p-2 sm:p-2.5 flex flex-col justify-between items-center backface-hidden overflow-hidden ${
          isUltimate && isRevealed ? "bg-gradient-to-b from-red-950 via-[#2a0d10] to-slate-900" : "bg-slate-900"
        } ${borderGlow} @container`}>
          <div className="flex justify-between w-full items-center gap-1">
            {/* 일반 등급도 배지를 붙여 카드끼리 이미지 위치가 같게 한다 */}
            <span className={`shrink-0 whitespace-nowrap text-[11px] font-extrabold px-1.5 py-0.5 rounded tracking-wide ${getRarityBadgeStyle(card.rarity)}`}>
              {getKoreanRarityName(card.rarity)}
            </span>
            {card.probability !== undefined && card.probability > 0 && isRevealed && (
              <span className="hidden @[6.5rem]:inline-block shrink-0 whitespace-nowrap tabular-nums text-[11px] text-slate-400 font-extrabold bg-slate-950/60 px-1.5 py-0.5 rounded border border-slate-800/40 z-10 select-none">
                {probabilityLabel}
              </span>
            )}
          </div>
          
          {!imageError && card.image_url ? (
            <div className="w-full aspect-square max-h-[58%] sm:max-h-[60%] flex items-center justify-center bg-slate-950/50 rounded-lg p-1 border border-slate-800/80 relative group-hover:scale-105 transition-transform overflow-hidden">
              <Box className="w-8 h-8 text-slate-700 absolute inset-0 m-auto -z-10" />
              <img 
                src={card.image_url} 
                alt={card.name}
                className="object-contain max-h-full max-w-full drop-shadow-[0_4px_8px_rgba(0,0,0,0.5)]"
                onError={() => setImageError(true)}
              />
              {narrowProbability}
            </div>
          ) : (
            <div className="relative w-full flex-1 flex items-center justify-center p-1 text-center overflow-hidden">
              {narrowProbability}
              <span 
                className="font-black text-slate-200 tracking-tight break-all whitespace-normal block w-full text-center"
                style={{
                  wordBreak: 'keep-all',
                  overflowWrap: 'anywhere',
                  lineHeight: '1.1',
                  fontSize: card.name.length > 20 
                    ? '10px' 
                    : card.name.length > 12 
                      ? '11px' 
                      : '12px',
                  transform: card.name.length > 20 
                    ? 'scale(0.85)' 
                    : card.name.length > 12 
                      ? 'scale(0.9)' 
                      : 'scale(1)',
                  transformOrigin: 'center',
                }}
              >
                {card.name}
              </span>
            </div>
          )}

          {!imageError && card.image_url && (
            <div className="text-center w-full mt-1 overflow-hidden">
              <h4 
                className="font-bold text-slate-200 whitespace-normal block w-full text-center"
                style={{
                  fontSize: '10px',
                  lineHeight: '1.15',
                  wordBreak: 'keep-all',
                  overflowWrap: 'anywhere',
                  transform: card.name.length > 20 
                    ? 'scale(0.8)' 
                    : card.name.length > 12 
                      ? 'scale(0.9)' 
                      : 'scale(1)',
                  transformOrigin: 'center top',
                }}
                title={card.name}
              >
                {card.name}
              </h4>
            </div>
          )}

          {/* 확률 표시 위치 상단 헤더로 이동 완료 */}

          {/* 보너스 오버레이 박스 (카드 뒤집혔을 때만 팝업 - 스포 차단) */}
          {card.bonus && isRevealed && (
            <div className="absolute inset-0 rounded-xl bg-slate-950/95 border-2 border-amber-400 p-2 flex flex-col justify-between items-center z-20 animate-[fadeIn_0.3s_ease-out] shadow-[0_0_20px_rgba(245,158,11,0.5)]">
              {/* 보너스 헤더 뱃지 */}
              <div className="flex justify-between w-full items-center">
                <span className="text-[11px] font-extrabold bg-amber-500 text-slate-950 px-1.5 py-0.5 rounded-full flex items-center gap-0.5 shadow-md">
                  <Sparkles className="w-2.5 h-2.5 fill-current" />
                  보너스
                </span>
                {card.bonus.rarity !== "COMMON" && (
                  <span className={`shrink-0 whitespace-nowrap text-[11px] font-extrabold px-1 py-0.5 rounded ${getRarityBadgeStyle(card.bonus.rarity)}`}>
                    {getKoreanRarityName(card.bonus.rarity)}
                  </span>
                )}
              </div>

              {/* 보너스 입자 애니메이션 데코 */}
              <div className="absolute inset-0 pointer-events-none overflow-hidden rounded-xl">
                {[...Array(4)].map((_, i) => (
                  <div
                    key={i}
                    className="absolute w-1.5 h-1.5 bg-amber-400 rounded-full"
                    style={{
                      left: `${20 + ((i * 17) % 60)}%`,
                      top: `${60 + ((i * 23) % 30)}%`,
                      animation: `particleUp ${1 + ((i * 13) % 10) / 10}s ease-out infinite`,
                      animationDelay: `${((i * 7) % 5) / 10}s`
                    }}
                  />
                ))}
              </div>

              {!bonusImageError && card.bonus.image_url ? (
                <div className="w-full aspect-square max-h-[58%] sm:max-h-[60%] flex items-center justify-center bg-slate-900 rounded-lg p-1 border border-amber-500/20 relative overflow-hidden">
                  <img 
                    src={card.bonus.image_url} 
                    alt={card.bonus.name}
                    className="object-contain max-h-full max-w-full drop-shadow-[0_2px_4px_rgba(245,158,11,0.3)]"
                    onError={() => setBonusImageError(true)}
                  />
                </div>
              ) : (
                <div className="w-full flex-1 flex items-center justify-center p-1 text-center overflow-hidden">
                  <span 
                    className="font-black text-amber-400 tracking-tight break-all whitespace-normal block w-full text-center"
                    style={{
                      wordBreak: 'keep-all',
                      overflowWrap: 'anywhere',
                      lineHeight: '1.1',
                      fontSize: card.bonus.name.length > 20 
                        ? '10px' 
                        : card.bonus.name.length > 12 
                          ? '11px' 
                          : '12px',
                      transform: card.bonus.name.length > 20 
                        ? 'scale(0.85)' 
                        : card.bonus.name.length > 12 
                          ? 'scale(0.9)' 
                          : 'scale(1)',
                      transformOrigin: 'center',
                    }}
                  >
                    {card.bonus.name}
                  </span>
                </div>
              )}

              <div className="text-center w-full z-10 overflow-hidden">
                {!bonusImageError && card.bonus.image_url && (
                  <h4 
                    className="font-black text-amber-400 whitespace-normal block w-full text-center"
                    style={{
                      fontSize: '10px',
                      lineHeight: '1.15',
                      wordBreak: 'keep-all',
                      overflowWrap: 'anywhere',
                      transform: card.bonus.name.length > 20 
                        ? 'scale(0.8)' 
                        : card.bonus.name.length > 12 
                          ? 'scale(0.9)' 
                          : 'scale(1)',
                      transformOrigin: 'center top',
                    }}
                    title={card.bonus.name}
                  >
                    {card.bonus.name}
                  </h4>
                )}
                {card.bonus.is_extra_crate && (
                  <div className="text-[11px] font-extrabold text-amber-300/90 mt-0.5 animate-pulse inline-flex items-center gap-0.5">
                    <Sparkles className="h-2 w-2" /> 상자 1개 환급 완료!
                  </div>
                )}
                {card.bonus.token_count > 0 && (
                  <div className="text-[11px] font-extrabold text-amber-300/90 mt-0.5 animate-pulse inline-flex items-center gap-0.5">
                    <Sparkles className="h-2 w-2" /> 토큰 +{card.bonus.token_count}개 자동지급!
                  </div>
                )}
                {card.bonus.is_prime_parcel && (
                  <div className="text-[11px] font-extrabold text-pink-400 mt-0.5 animate-pulse inline-flex items-center gap-0.5">
                    <Sparkles className="h-2 w-2" /> 최고급 꾸러미 획득!
                  </div>
                )}
              </div>

              {card.bonus.probability !== undefined && card.bonus.probability > 0 && (
                <div className="absolute bottom-8.5 left-2 text-[11px] text-amber-400 font-extrabold bg-slate-950/70 px-1 py-0.2 rounded border border-amber-500/20 z-25 select-none">
                  {parseFloat((card.bonus.probability * 100).toFixed(4))}%
                </div>
              )}
            </div>
          )}
        </div>

        {/* 카드 뒷면 (가려짐) */}
        <div className={`absolute inset-0 rounded-xl flex flex-col items-center justify-center backface-hidden rotate-y-180 border ${
          isUltimate
            ? "bg-gradient-to-br from-red-950 via-slate-950 to-red-950 border-red-500 shadow-[0_0_20px_rgba(239,68,68,0.6)] animate-pulse"
            : isHighRarity
              ? "bg-gradient-to-br from-amber-950 via-slate-950 to-amber-950 border-amber-500 shadow-[0_0_20px_rgba(245,158,11,0.6)] animate-pulse"
              : "bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 border-slate-800 shadow-md"
        }`}>
          <div className={`w-10 h-10 rounded-full border flex items-center justify-center group-hover:scale-110 transition-transform ${
            isUltimate
              ? "bg-red-950/60 border-red-400/50 shadow-[0_0_10px_rgba(239,68,68,0.45)]"
              : isHighRarity
              ? "bg-amber-950/60 border-amber-400/50 shadow-[0_0_10px_rgba(245,158,11,0.4)]"
              : "bg-slate-900 border-slate-800 shadow-[inset_0_0_10px_rgba(0,0,0,0.8)]"
          }`}>
            <Box className={`w-5 h-5 ${
              isUltimate ? "text-red-400 drop-shadow-[0_0_5px_rgba(239,68,68,0.8)]" : isHighRarity ? "text-amber-400 drop-shadow-[0_0_5px_rgba(245,158,11,0.8)]" : "text-amber-500"
            }`} />
          </div>
          <span className={`text-[11px] uppercase mt-2 tracking-widest ${
            isUltimate ? "text-red-400 font-black" : isHighRarity ? "text-amber-400 font-black" : "text-slate-500 font-bold"
          }`}>
            <span aria-hidden="true">뒤집기</span>
          </span>
        </div>
      </div>
    </div>
  );
}

// ----------------------------------------------------
// VaultCard Props & Component
// ----------------------------------------------------
interface VaultCardProps {
  item: PrimeParcelItem;
  count: number;
  hasObtained: boolean;
  getRarityBadgeStyle: (rarity: string) => string;
}

export function VaultCard({ item, count, hasObtained, getRarityBadgeStyle }: VaultCardProps) {
  const [imageError, setImageError] = useState(false);

  return (
    <div
      className={`relative bg-slate-950/80 border rounded-2xl p-4 flex flex-col justify-between items-center transition-all ${
        hasObtained
          ? "border-amber-500/50 shadow-[0_0_15px_rgba(245,158,11,0.15)] animate-[fadeIn_0.5s_ease-out]"
          : "border-slate-800/80 opacity-55"
      }`}
    >
      {hasObtained && (
        <span className="absolute top-2 right-2 bg-gradient-to-r from-amber-500 to-orange-600 text-slate-950 font-black text-xs px-2 py-0.5 rounded-full shadow-md z-10">
          x{count}
        </span>
      )}

      {!imageError && item.image_url ? (
        <div className="w-full aspect-square bg-slate-900 rounded-xl p-2 border border-slate-800/60 flex items-center justify-center relative overflow-hidden group">
          <img
            src={item.image_url}
            alt={item.name}
            className={`object-contain max-h-full max-w-full drop-shadow-[0_4px_8px_rgba(0,0,0,0.5)] transition-all duration-350 ${
              hasObtained ? "grayscale-0 group-hover:scale-105" : "grayscale"
            }`}
            onError={() => setImageError(true)}
          />
        </div>
      ) : (
        <div className="w-full aspect-square bg-slate-900 rounded-xl p-4 border border-slate-800/60 flex items-center justify-center text-center overflow-hidden">
          <span 
            className={`font-black leading-[1.1] tracking-tight break-all whitespace-normal block w-full text-center ${
              hasObtained ? "text-slate-200" : "text-slate-500 grayscale"
            }`}
            style={{
              wordBreak: 'keep-all',
              overflowWrap: 'anywhere',
              fontSize: item.name.length > 20 
                ? '10px' 
                : item.name.length > 12 
                  ? '11px' 
                  : '12px',
              transform: item.name.length > 20 
                ? 'scale(0.85)' 
                : item.name.length > 12 
                  ? 'scale(0.9)' 
                  : 'scale(1)',
              transformOrigin: 'center',
            }}
          >
            {item.name}
          </span>
        </div>
      )}

      <div className="text-center w-full mt-4">
        {item.rarity !== "COMMON" && (
          <span className={`text-[11px] font-extrabold px-2 py-0.5 rounded tracking-wide inline-block mb-1.5 ${getRarityBadgeStyle(item.rarity)}`}>
            {getKoreanRarityName(item.rarity)}
          </span>
        )}
        {!imageError && item.image_url && (
          <h4 
            className="font-black text-slate-200 whitespace-normal block w-full text-center"
            style={{
              fontSize: '10px',
              lineHeight: '1.15',
              wordBreak: 'keep-all',
              overflowWrap: 'anywhere',
              transform: item.name.length > 20 
                ? 'scale(0.85)' 
                : item.name.length > 12 
                  ? 'scale(0.9)' 
                  : 'scale(1)',
              transformOrigin: 'center top',
            }}
            title={item.name}
          >
            {item.name}
          </h4>
        )}
        <p className="text-[11px] text-slate-500 mt-1">
          {hasObtained ? "소장 완료" : "미획득"}
        </p>
      </div>
    </div>
  );
}

// ----------------------------------------------------
// HistoryCard Props & Component
// ----------------------------------------------------
interface HistoryCardProps {
  item: HistoryItem;
  getRarityBadgeStyle: (rarity: string) => string;
}

export function HistoryCard({ item, getRarityBadgeStyle }: HistoryCardProps) {
  const [imageError, setImageError] = useState(false);

  return (
    <div
      className="bg-slate-950/80 border border-slate-800/80 p-3 rounded-xl flex items-center gap-4 hover:border-slate-700 transition-all"
    >
      <div className="w-12 h-12 bg-slate-900 rounded border border-slate-800 p-1 flex items-center justify-center shrink-0">
        {!imageError && item.image_url ? (
          <img
            src={item.image_url}
            alt={item.name}
            className="max-h-full max-w-full object-contain"
            onError={() => setImageError(true)}
          />
        ) : (
          <Box className="w-6 h-6 text-slate-700" />
        )}
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex flex-wrap items-center gap-1.5">
          {item.rarity !== "COMMON" && (
            <span className={`text-[11px] font-extrabold px-1.5 py-0.5 rounded ${getRarityBadgeStyle(item.rarity)}`}>
              {getKoreanRarityName(item.rarity)}
            </span>
          )}
          {item.isFromPrimeParcel && (
            <span className="text-[11px] font-extrabold bg-pink-900/60 text-pink-400 px-1.5 py-0.5 rounded">
              꾸러미
            </span>
          )}
          {item.isBonus && (
            <span className="text-[11px] font-extrabold bg-amber-500 text-slate-950 px-1.5 py-0.5 rounded flex items-center gap-0.5">
              <Sparkles className="h-2.5 w-2.5" /> 보너스
            </span>
          )}
        </div>
        <h4 
          className="text-xs font-bold text-slate-200 whitespace-normal block w-full mt-1"
          style={{
            wordBreak: 'keep-all',
            overflowWrap: 'anywhere',
            lineHeight: '1.2',
          }}
          title={item.name}
        >
          {item.name}
        </h4>
        <span className="text-[11px] text-slate-500 mt-0.5 block">
          {item.timestamp.toLocaleTimeString()}
        </span>
      </div>
    </div>
  );
}

const REVEAL_SUMMARY_ORDER = ["ULTIMATE", "LEGENDARY", "EPIC", "ELITE", "RARE", "SPECIAL", "COMMON"] as const;

/** 카드를 모두 뒤집은 뒤에 보여 주는 개봉 요약. 뒤집기 전에는 결과가 드러나지 않도록 부모가 노출 시점을 정한다. */
export function RevealSummary({ cards, getRarityBadgeStyle }: {
  cards: DrawnCard[];
  getRarityBadgeStyle: (rarity: string) => string;
}) {
  const counts = REVEAL_SUMMARY_ORDER.map((rarity) => ({
    rarity,
    count: cards.filter((card) => card.rarity === rarity).length,
  })).filter((entry) => entry.count > 0);
  const best = REVEAL_SUMMARY_ORDER.map((rarity) => cards.find((card) => card.rarity === rarity)).find(Boolean);

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-slate-800 bg-slate-950/50 px-3 py-2.5 text-xs" aria-live="polite">
      <span className="font-black text-slate-300">이번 개봉 {cards.length}장</span>
      <div className="flex flex-wrap gap-1.5">
        {counts.map(({ rarity, count }) => (
          <span key={rarity} className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-extrabold ${getRarityBadgeStyle(rarity)}`}>
            {getKoreanRarityName(rarity)} {count}
          </span>
        ))}
      </div>
      {best && (
        <span className="min-w-0 truncate text-slate-400">
          가장 좋은 카드: <span className="font-bold text-amber-400">{best.name}</span>
        </span>
      )}
    </div>
  );
}
