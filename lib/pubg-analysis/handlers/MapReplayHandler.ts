import { BaseHandler } from './BaseHandler';
import { classifyDamageCause, classifyThrowable } from '../replayEventKinds';

const actorLocation = (actor: any) => actor?.location ?? actor?.loc;

// 차종이 다른 두 기록의 식별자나 좌석은 섞지 않는다.
function replayVehicle(event: any, actor: any) {
  const top = event.vehicle;
  const nested = actor?.vehicle;
  if (!nested?.vehicleId || (top?.vehicleId && top.vehicleId !== nested.vehicleId)) return top ?? nested;
  if (top?.vehicleUniqueId != null && String(top.vehicleUniqueId) !== String(nested.vehicleUniqueId)) return top;
  return {
    vehicleId: nested.vehicleId,
    vehicleUniqueId: top?.vehicleUniqueId ?? nested.vehicleUniqueId,
    seatIndex: top?.seatIndex ?? nested.seatIndex,
  };
}

const altitude = (loc: any) => Number.isFinite(loc?.z) ? loc.z / 100 : undefined;

/**
 * [V26.0] MapReplayHandler
 * 지도 시각화를 위한 경로 데이터 및 특수 효과(폭발, 연막 등) 이벤트를 처리합니다.
 */
export class MapReplayHandler extends BaseHandler {
  
  handleEvent(e: any, ts: number, elapsed: number): void {
    const type = e._T || e.Type || e.event || "UNKNOWN";
    const lowerType = type.toLowerCase();
    
    // 0. 페이즈 전환 추적 (common.isGame 우선 활용)
    const commonIsGame = e.common?.isGame ?? e.Common?.IsGame;
    if (commonIsGame !== undefined) {
      const phaseFromCommon = Math.floor(commonIsGame);
      if (phaseFromCommon > 0) this.state.currentPhase = phaseFromCommon;
    }
    
    if (lowerType === "logphasechange" || lowerType === "logphasestart") {
      if (e.phase !== undefined && e.phase > 0) this.state.currentPhase = e.phase;
      return;
    }

    // 1. 자기장 및 게임 상태 (주기적 데이터)
    if (type === "LogGameStatePeriodic" && e.gameState) {
      this.handleZoneEvent(e, elapsed);
      return;
    }

    // 2. 캐릭터 생성 및 부활(복귀)
    const recall = lowerType.includes("recall");
    const landing = lowerType === "logparachutelanding";
    const returnRevive = lowerType === "logplayerrevive" && /^(br|redeploy|recall|bluechip)$/i.test(e.reviveType);
    if (lowerType === "logplayercreate" || lowerType.includes("redeploy") || recall || landing || returnRevive) {
      this.handlePlayerCreate(e, elapsed, recall ? "recall_pending" : landing ? "landing" : "create");
      return;
    }

    if (lowerType === "logplayerposition") {
      this.handlePosition(e, elapsed);
      return;
    }

    // 3. 교전 및 상태 변화 (기절, 사망, 부활)
    if (lowerType === "logplayermakegroggy" || lowerType === "logplayermakedbno") {
      this.handleGroggy(e);
      // Groggy는 Kill과 구조가 비슷하므로 아래 로직으로 이어서 처리
    }

    const isKill = lowerType.includes("kill") || lowerType.includes("death");
    const isGroggy = lowerType === "logplayermakedbno" || lowerType.includes("makegroggy") || lowerType.includes("knock");
    const isRevive = lowerType.includes("revive");

    if (isKill || isGroggy || isRevive) {
      this.handleCombatStatus(e, elapsed, isKill, isGroggy, isRevive);
      return;
    }

    // 4. 공격 및 피해
    if (lowerType === "logplayerattack") {
      this.handleAttack(e, elapsed);
      return;
    }

    if (lowerType === "logplayertakedamage") {
      this.handleDamage(e, elapsed);
      return;
    }

    // 5. 탈것
    if (lowerType === "logvehicleride" || lowerType === "logvehicleleave") {
      this.handleVehicle(e, elapsed, lowerType.includes("ride"));
      return;
    }

    // 5.5. 보급 상자
    if (lowerType === "logcarepackagespawn") {
      this.handleCarePackageSpawn(e, elapsed);
      return;
    }
    if (lowerType === "logcarepackageland") {
      this.handleCarePackageLand(e, elapsed);
      return;
    }

    // 6. 투척물: 텔레메트리에는 착탄·폭발 좌표가 없어 던진 위치만 기록한다.
    if (lowerType === "logplayerusethrowable") {
      this.handleThrowable(e, elapsed);
      return;
    }
  }

  private scaleX(x: number) { return (x / this.state.mapSize) * 8192; }
  private scaleY(y: number) { return (y / this.state.mapSize) * 8192; }

  private handleZoneEvent(e: any, elapsed: number) {
    const gs = e.gameState;
    this.state.mapZoneEvents.push({
      time: e._D,
      relativeTimeMs: elapsed,
      // [V58.3] 🚨 텔레메트리 팩트 체크: 필드명과 실제 역할이 반대입니다 (가이드 준수)
      // poisonGasWarningRadius: White Zone (정적인 다음 안전구역)
      // safetyZoneRadius: Blue Zone (연속적으로 줄어드는 현재 자기장)
      whiteX: gs.poisonGasWarningPosition?.x != null ? this.scaleX(gs.poisonGasWarningPosition.x) : null,
      whiteY: gs.poisonGasWarningPosition?.y != null ? this.scaleY(gs.poisonGasWarningPosition.y) : null,
      whiteRadius: gs.poisonGasWarningRadius != null ? this.scaleX(gs.poisonGasWarningRadius) : null,
      blueX: gs.safetyZonePosition?.x != null ? this.scaleX(gs.safetyZonePosition.x) : null,
      blueY: gs.safetyZonePosition?.y != null ? this.scaleY(gs.safetyZonePosition.y) : null,
      blueRadius: gs.safetyZoneRadius != null ? this.scaleX(gs.safetyZoneRadius) : null,
      phase: this.state.currentPhase || 0
    });
  }

  private handlePlayerCreate(e: any, elapsed: number, type: "recall_pending" | "create" | "landing") {
    const target = e.recalledPlayer ?? e.victim ?? e.recallingPlayer ?? e.character;
    const entries = e.recalledPlayers?.length ? e.recalledPlayers : e.characters?.length ? e.characters : [target];
    const seen = new Set<string>();
    if (!Array.isArray(entries)) return;
    entries.forEach((entry: any) => {
      const char = entry?.character ?? entry;
      if (!char || typeof char.name !== "string" || !char.name.trim()) return;
      if (seen.has(char.name)) return;
      seen.add(char.name);
      const loc = actorLocation(char);
      this.state.mapEvents.push({
        type,
        source: e._T,
        z: altitude(loc),
        time: e._D,
        relativeTimeMs: elapsed,
        name: char.name,
        isTeam: this.isTeammate(char),
        teamId: char.teamId,
        x: this.scaleX(loc?.x ?? 0),
        y: this.scaleY(loc?.y ?? 0),
      });
    });
  }

  private handlePosition(e: any, elapsed: number) {
    const char = e.character;
    if (!char || !char.name) return;

    const isTeam = this.isTeammate(char);
    
    const loc = actorLocation(char);

    this.state.lastPosByPlayer.set(char.name, { x: loc?.x ?? 0, y: loc?.y ?? 0 });

    // 🎯 차량 동승 유령 버그 해결: LogPlayerPosition 시점에 최상위 vehicle 정보 또는 캐릭터 내의 vehicle 정보를 매치
    const vehicle = replayVehicle(e, char);
    const vehicleId = vehicle?.vehicleId || null;
    // vehicleId는 차종 이름이라 같은 종류의 차량을 구분하지 못한다. 차량 한 대는 vehicleUniqueId로 식별한다.
    const vehicleUniqueId = vehicle?.vehicleUniqueId != null ? String(vehicle.vehicleUniqueId) : null;

    this.state.mapEvents.push({
      type: "position",
      time: e._D,
      relativeTimeMs: elapsed,
      name: char.name,
      teamId: char.teamId,
      isTeam: isTeam,
      x: this.scaleX(loc?.x ?? 0),
      y: this.scaleY(loc?.y ?? 0),
      z: altitude(loc),
      health: char.health ?? 100,
      vehicleId: vehicleId,
      vehicleUniqueId: vehicleUniqueId,
    });
  }

  private handleGroggy(e: any) {
    const victimId = e.victim?.accountId;
    const attackerId = e.attacker?.accountId;
    if (victimId && attackerId) {
      this.state.groggyMap.set(victimId, { attackerAccountId: attackerId, attackerName: e.attacker?.name || "" });
    }
  }

  private handleCombatStatus(e: any, elapsed: number, isKill: boolean, isGroggy: boolean, isRevive: boolean) {
    const attackerObj = (isKill && e.killer) || e.finisher || e.attacker || e.killer || e.reviver || null;
    const victimObj = e.victim;
    const isEnvKill = !attackerObj || attackerObj.accountId === victimObj?.accountId;
    const attackerName = isEnvKill ? (isRevive ? "자가부활" : "환경/자연사") : (attackerObj?.name || "알 수 없음");
    const victimName = victimObj?.name || "알 수 없음";

    const teamKillerAccountIds = e.teamKillers_AccountId ?? e.teamKillerAccountIds;
    const isTeamKill = isKill && Array.isArray(teamKillerAccountIds) &&
      [e.killer, e.attacker, e.finisher].some((actor: any) =>
        typeof actor?.accountId === "string" && teamKillerAccountIds.includes(actor.accountId));
    const isAttackerTeam = this.isTeammate(attackerObj);
    const isVictimTeam = this.isTeammate(victimObj);

    // 어시스트 처리
    const assistantAccountIds = e.assists_AccountId ?? e.assistantAccountIds;
    const assistants = Array.isArray(assistantAccountIds) ? assistantAccountIds.map((aid: string) => ({
      accountId: aid,
      name: this.state.actorNamesById?.get(aid)
    })) : [];

    let vX = null, vY = null;
    if (!isRevive) {
      vX = e.attacker?.viewDir?.x ?? e.finisher?.viewDir?.x ?? e.killer?.viewDir?.x;
      vY = e.attacker?.viewDir?.y ?? e.finisher?.viewDir?.y ?? e.killer?.viewDir?.y;
    }

    const victimLoc = actorLocation(victimObj);
    const attackerLoc = actorLocation(attackerObj);
    const charLoc = victimLoc ?? attackerLoc ?? { x: 0, y: 0 };
    const isSystemName = ["환경/자연사", "알 수 없음", "자가부활", "자연사"].includes(attackerName);
    // V2에서 킬을 올린 플레이어가 있으면 해당 플레이어의 피해 기록을 사용한다.
    const sameFinisher = !!e.killer?.accountId && e.killer.accountId === e.finisher?.accountId;
    const killDamage = e.killer ? e.killerDamageInfo ?? (sameFinisher ? e.finishDamageInfo : undefined) : e.finishDamageInfo;
    
    this.state.mapEvents.push({
      type: isKill ? "kill" : (isGroggy ? "groggy" : "revive"),
      time: e._D,
      relativeTimeMs: elapsed,
      attacker: attackerName,
      attackerAccountId: attackerObj?.accountId,
      attackerTeamId: attackerObj?.teamId,
      victim: victimName,
      victimAccountId: victimObj?.accountId,
      victimTeamId: victimObj?.teamId,
      teamId: isAttackerTeam ? (attackerObj?.teamId ?? 999) : (victimObj?.teamId ?? 999),
      x: this.scaleX(charLoc.x),
      y: this.scaleY(charLoc.y),
      victimZ: altitude(victimLoc),
      attackId: e.attackId,
      dBNOId: e.dBNOId,
      reviveType: e.reviveType,
      victimX: this.scaleX(victimLoc?.x ?? 0),
      victimY: this.scaleY(victimLoc?.y ?? 0),
      vX: vX, 
      vY: vY,
      weapon: (isKill ? killDamage?.damageCauserName : undefined) || e.damageCauserName || e.damageReason || "",
      isTeamAttacker: !!isAttackerTeam,
      isTeamVictim: !!isVictimTeam,
      isTeamKill: !!isTeamKill,
      isSystem: isSystemName,
      assistants: assistants,
    });
  }

  private handleAttack(e: any, elapsed: number) {
    const attacker = e.attacker;
    if (!attacker) return;
    // 투척 한 번에 LogPlayerAttack과 LogPlayerUseThrowable이 함께 남는다. 투척은 후자에서만 기록한다.
    if (classifyThrowable(e.weapon?.itemId)) return;

    this.state.mapEvents.push({
      type: "shot",
      time: e._D,
      relativeTimeMs: elapsed,
      name: attacker.name,
      accountId: attacker.accountId,
      teamId: attacker.teamId,
      isTeam: this.isTeammate(attacker),
      attackId: e.attackId,
      z: altitude(actorLocation(attacker)),
      x: this.scaleX(actorLocation(attacker)?.x ?? 0),
      y: this.scaleY(actorLocation(attacker)?.y ?? 0),
      weapon: e.weapon?.itemId || e.attackType || "",
    });
  }

  private handleDamage(e: any, elapsed: number) {
    if (e.attacker && e.victim) {
      const victim = actorLocation(e.victim);
      const attacker = actorLocation(e.attacker);
      this.state.mapEvents.push({
        type: "damage",
        time: e._D,
        relativeTimeMs: elapsed,
        attackId: e.attackId,
        attackerName: e.attacker.name,
        attackerAccountId: e.attacker.accountId,
        victimName: e.victim.name,
        victimAccountId: e.victim.accountId,
        damage: e.damage,
        x: Number.isFinite(victim?.x) ? this.scaleX(victim.x) : undefined,
        y: Number.isFinite(victim?.y) ? this.scaleY(victim.y) : undefined,
        z: Number.isFinite(victim?.z) ? victim.z / 100 : undefined,
        attackerX: Number.isFinite(attacker?.x) ? this.scaleX(attacker.x) : undefined,
        attackerY: Number.isFinite(attacker?.y) ? this.scaleY(attacker.y) : undefined,
        attackerZ: Number.isFinite(attacker?.z) ? attacker.z / 100 : undefined,
        cause: classifyDamageCause(e.damageTypeCategory, e.damageCauserName),
      });
    }
  }

  private handleVehicle(e: any, elapsed: number, isRide: boolean) {
    const char = e.character || e.attacker;
    if (char) {
      const vehicle = replayVehicle(e, char);
      this.state.mapEvents.push({
        type: isRide ? "ride" : "leave",
        time: e._D,
        relativeTimeMs: elapsed,
        name: char.name,
        accountId: char.accountId,
        teamId: char.teamId,
        isTeam: this.isTeammate(char),
        seatIndex: vehicle?.seatIndex,
        z: altitude(actorLocation(char)),
        vehicle: vehicle?.vehicleId,
        vehicleUniqueId: vehicle?.vehicleUniqueId != null ? String(vehicle.vehicleUniqueId) : undefined,
        x: this.scaleX(actorLocation(char)?.x ?? 0),
        y: this.scaleY(actorLocation(char)?.y ?? 0),
      });
    }
  }

  private handleThrowable(e: any, elapsed: number) {
    const char = e.character || e.attacker;
    if (!char) return;
    const itemId = e.item?.itemId || e.weapon?.itemId || "";
    const throwable = classifyThrowable(itemId);
    if (!throwable) return;

    this.state.mapEvents.push({
      type: "throw",
      time: e._D,
      relativeTimeMs: elapsed,
      name: char.name,
      weapon: itemId.toLowerCase(),
      throwable,
      x: this.scaleX(actorLocation(char)?.x ?? 0),
      y: this.scaleY(actorLocation(char)?.y ?? 0),
    });
  }

  private handleCarePackageSpawn(e: any, elapsed: number) {
    const loc = e.itemPackage?.location ?? e.location ?? e.loc;
    if (loc) {
      this.state.mapEvents.push({
        type: "carepackage_spawn",
        time: e._D,
        relativeTimeMs: elapsed,
        x: this.scaleX(loc.x),
        y: this.scaleY(loc.y),
        z: (loc.z ?? 0) / 100
      });
    }
  }

  private handleCarePackageLand(e: any, elapsed: number) {
    const loc = e.itemPackage?.location ?? e.location ?? e.loc;
    if (loc) {
      this.state.mapEvents.push({
        type: "carepackage_land",
        time: e._D,
        relativeTimeMs: elapsed,
        x: this.scaleX(loc.x),
        y: this.scaleY(loc.y),
        z: (loc.z ?? 0) / 100
      });
    }
  }
}
