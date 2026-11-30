import { BaseHandler } from './BaseHandler';
import { normalizeName, calcDist3D } from '../utils';
import { normalizeTelemetryLocation } from '../telemetryContract';
import { DEATH_CONTEXT_MAX_LOCATION_AGE_MS } from '../deathContext';
import { TACTICAL_THRESHOLDS } from '../constants';

export class PositionHandler extends BaseHandler {
  private readonly accountIdsByName = new Map<string, string>();
  private readonly accountAliases = new Set<string>();
  // 현재 생명의 상태. 기절 별칭(Groggy·DBNO)과 사망 별칭(Kill·KillV2)이 함께 와도 한 번만 센다.
  private myLifeState: "alive" | "down" | "dead" = "alive";
  handleEvent(e: any, ts: number, elapsed: number): void {
    this.syncMyLifeState();
    switch (e._T) {
      case "LogPlayerPosition":
        this.handlePosition(e, ts, elapsed);
        break;
      case "LogParachuteLanding":
        this.handleLanding(e);
        break;
      case "LogPlayerCreate":
        this.handlePlayerCreate(e, ts);
        break;
      case "LogPlayerTakeDamage":
        this.updateParticipantLocations(e, ts);
        break;
      case "LogPlayerMakeDBNO":
      case "LogPlayerKill":
      case "LogPlayerKillV2":
      case "LogPlayerMakeGroggy":
      case "LogPlayerRevive":
        this.updateParticipantLocations(e, ts);
        this.recordMyDownIsolation(e, ts);
        break;
    }
  }

  private handlePosition(e: any, ts: number, elapsed: number) {
    const pName = normalizeName(e.character?.name || "");
    if (!pName) return;

    const charLoc = normalizeTelemetryLocation(e.character.location ?? e.character.loc);
    if (!charLoc) return;

    this.updateParticipantLocations(e, ts);
    
    if (pName === this.state.lowerNickname) {
      // console.log(`[DEBUG-POS] My Position Updated: ${charLoc.x}, ${charLoc.y}`);
    }

    const isLanded = this.state.hasLanded;
    const isAfterStart = elapsed > 120 * 1000;

    const isInVehicle = !!(e.character.vehicle || e.vehicle);

    if (this.isMe(e.character) && (isLanded || isAfterStart) &&
      (this.state.playerAliveStatus.get(this.state.lowerNickname) !== false || this.state.playerAliveStatus.get(this.state.myAccountId) !== false)) {

      // [V16.0] 탈것 이동 거리 누적
      if (isInVehicle) {
        // A valid in-vehicle position is an observation even when the player
        // did not move between two samples (distance 0 remains measured 0).
        this.state.vehicleSampleCount++;
        const lastLoc = this.state.lastMyLoc;
        if (lastLoc) {
          const d = calcDist3D(charLoc, lastLoc) / 100; // [V47.0] cm -> m 변환
          if (d > 0.1 && d < 1000) { // 비정상적인 도약(순간이동 등) 제외
            this.state.vehicleDistance = (this.state.vehicleDistance || 0) + d;
          }
        }
      }
      this.state.lastMyLoc = { x: charLoc.x, y: charLoc.y, z: charLoc.z || 0 };

      // [V16.0] 사용 무기 목록 업데이트
      const weaponId = e.character.weaponId || (e.character.heldItems && e.character.heldItems[0]?.itemId);
      if (weaponId && weaponId !== "None" && !weaponId.includes("Item_Attach")) {
        this.state.weaponMatchCount.add(weaponId);
      }

      // 기존 고립도 샘플링 (탈것에 타지 않았을 때만)
      if (!isInVehicle && ts - this.state.lastIsolationSampleTime >= 5000) {
        this.state.lastIsolationSampleTime = ts;
        const iso = this.calculateIsolationData(ts);
        if (iso) {
          this.state.isolationData = {
            ...iso,
            combatIsolation: 0,
            deathIsolation: 0,
            isCrossfire: false
          } as any;

          this.state.totalMinDistSum += iso.minDist;
          this.state.totalHeightDiffSum += iso.heightDiff;
          this.state.totalNearbyTeammatesSum += iso.teammateCount;
          this.state.totalIsolationSum += iso.isolationIndex;
          this.state.isolationSampleCount++;
          this.state.lastValidIsolationSampleTime = ts;
        }
      }
    }
  }

  private handleLanding(e: any) {
    const pName = normalizeName(e.character?.name || "");
    if (this.isMe(e.character)) {
      this.state.hasLanded = true;
    }
  }

  private handlePlayerCreate(e: any, ts: number) {
    const pName = normalizeName(e.character?.name || "");
    if (pName) {
      // [계산 5] 기절 상태의 Create는 새 생명이 아니므로 기절 상태를 덮어쓰지 않는다.
      // 사망 뒤 Create(재투입 완료)의 생명 번호·roster 복구는 CombatHandler가 먼저 처리한다.
      if (this.state.playerAliveStatus.get(pName) !== "groggy") {
        this.state.playerAliveStatus.set(pName, true);
        if (e.character?.accountId) this.state.playerAliveStatus.set(e.character.accountId, true);
      }
      this.updateParticipantLocations(e, ts);
    }
  }

  private updateParticipantLocations(e: any, ts: number) {
    const update = (char: any) => {
      const loc = normalizeTelemetryLocation(char?.location ?? char?.loc);
      // 이름 없이 계정 ID만 온 사건도 같은 선수의 현재 위치다. 명단(roster)으로 이름을 찾아 함께 갱신한다.
      const name = char?.name ? normalizeName(char.name)
        : char?.accountId === this.state.myAccountId ? this.state.lowerNickname
        : (char?.accountId ? this.state.actorNamesById.get(char.accountId) : undefined);
      if (name && loc) {
        this.state.playerLocations.set(name, { x: loc.x, y: loc.y, z: loc.z || 0 });
        this.state.playerLocationTs.set(name, ts);
        if (char.accountId) {
          this.accountIdsByName.set(name, char.accountId);
          this.accountAliases.add(char.accountId);
          this.state.playerLocations.set(char.accountId, { x: loc.x, y: loc.y, z: loc.z || 0 });
          this.state.playerLocationTs.set(char.accountId, ts);
        }
      }
    };
    update(e.attacker);
    update(e.victim);
    update(e.character);
    update(e.maker);
    update(e.killer);
    update(e.finisher);
    update(e.dBNOMaker);
    update(e.reviver);
  }

  // [계산 6] 위치는 선수별 약 10초 간격 샘플이다. 사건 시점 근접 거리와 같은 기준으로 오래된 샘플은 현재 위치로 보지 않는다.
  private isFreshLocation(key: string | undefined, ts: number) {
    if (!key) return false;
    const at = this.state.playerLocationTs.get(key);
    return at !== undefined && ts - at >= 0 && ts - at <= DEATH_CONTEXT_MAX_LOCATION_AGE_MS;
  }

  // 소생·재투입(Create, Redeploy, BR 소생 등)은 CombatHandler가 내 생존 상태를 true로 되돌린다.
  // 그 전이를 따라가야 복귀 뒤 기절·사망을 새 생명으로 센다.
  private syncMyLifeState() {
    if (this.myLifeState === "alive") return;
    const status = this.state.playerAliveStatus.get(this.state.lowerNickname) ?? this.state.playerAliveStatus.get(this.state.myAccountId);
    if (status === true) this.myLifeState = "alive";
  }

  // [계산 7] 내가 기절한 순간, 또는 기절 없이 사망한 순간의 고립 지수를 기록한다. 소생되면 다음 기절을 새로 센다.
  private recordMyDownIsolation(e: any, ts: number) {
    if (!this.isMe(e.victim)) return;
    if (e._T === "LogPlayerRevive") return;
    const isKill = e._T === "LogPlayerKill" || e._T === "LogPlayerKillV2";
    if (this.myLifeState === "alive") {
      const iso = this.calculateIsolationData(ts, true);
      if (iso) this.state.dbnoIsolationSamples.push(iso.isolationIndex);
    }
    if (isKill) this.myLifeState = "dead";
    else if (this.myLifeState === "alive") this.myLifeState = "down";
  }

  private calculateIsolationData(ts: number, atMyDown = false) {
    const myKey = this.state.playerLocations.has(this.state.lowerNickname) ? this.state.lowerNickname : this.state.myAccountId;
    const charLoc = this.state.playerLocations.get(myKey);
    // 내 위치도 팀원·적과 같은 15초 기준으로 본다. 사건에 내 좌표가 없으면 오래된 위치로 재지 않는다.
    if (!this.isFreshLocation(myKey, ts)) return null;
    // 기절·사망 순간 기록은 CombatHandler가 내 상태를 먼저 바꾼 뒤에 오므로 내 생존 여부를 보지 않는다.
    if (!charLoc || (!atMyDown && this.state.playerAliveStatus.get(this.state.lowerNickname) === false && this.state.playerAliveStatus.get(this.state.myAccountId) === false)) return null;

    let minDist = 999999, minEnemyDist = 999999, hDiff = 0, nearbyTeammates = 0;
    let aliveTeammateCount = 0;

    this.state.teamNames.forEach(tName => {
      // A shared roster identifies the team, never the individual teammate.
      const tAccountId = this.accountIdsByName.get(tName);
      const status = this.state.playerAliveStatus.get(tName) ?? (tAccountId ? this.state.playerAliveStatus.get(tAccountId) : undefined);
      if (tName !== this.state.lowerNickname && status !== false && status !== "groggy") {
        const tKey = this.state.playerLocations.has(tName) ? tName : tAccountId;
        const tLoc = tKey ? this.state.playerLocations.get(tKey) : undefined;
        if (tLoc && this.isFreshLocation(tKey, ts)) {
          const d = calcDist3D(charLoc, tLoc) / 100; // [V47.0] cm -> m 변환
          if (d > 0.01) {
            aliveTeammateCount++;
            if (d < minDist) { 
              minDist = d; 
              hDiff = Math.abs(charLoc.z - tLoc.z) / 100; // [V55.2] cm -> m 변환
            }
            if (d < 100) nearbyTeammates++; // [V21] 100m 이내만 근접 아군으로 판정
          }
        }
      }
    });

    this.state.playerLocations.forEach((loc, name) => {
      if (this.accountAliases.has(name)) return; // Same player, not a second enemy observation.
      const rId = this.state.teamMapping.get(name);
      if (rId && rId !== this.state.myRosterId && this.state.playerAliveStatus.get(name) !== false && this.state.playerAliveStatus.get(name) !== "groggy"
        && this.isFreshLocation(name, ts)) {
        const d = calcDist3D(charLoc, loc) / 100; // [V47.0] cm -> m 변환
        if (d > 0.01 && d < minEnemyDist) minEnemyDist = d;
      }
    });

    // [V14] 유효성 검사 강화: 아군이 없거나 거리가 비상식적(2km 이상)이면 무효 처리
    if (aliveTeammateCount === 0 || minDist > 2000) return null;
    // [계산 6] 최근 관측된 적 위치가 없으면 고립 지수를 잴 수 없다. 먼 적(낮은 고립)으로 간주해 0을 만들지 않는다.
    if (minEnemyDist === 999999) return null;

    // [계산 7] 고립 지수 = 2 × 가장 가까운 생존 아군 거리 / max(30m, 가장 가까운 적 거리), 0~5.
    // 받쳐 줄 수 있는 아군 한 명까지의 거리를 본다. 평균 거리는 한 명만 멀리 있어도 붙어 있는 대열을 고립으로 부풀렸다.
    const safeMinEnemyDist = Math.max(30, minEnemyDist);
    const isolationIndex = Math.min(TACTICAL_THRESHOLDS.ISOLATION_MAX_RATIO, Number((2 * minDist / safeMinEnemyDist).toFixed(2)));

    return {
      isolationIndex,
      minDist: minDist === 999999 ? 0 : minDist, // [V21] 평균이 아닌 최단 거리 (UI 가독성)
      heightDiff: hDiff,
      teammateCount: nearbyTeammates
    };
  }
}
