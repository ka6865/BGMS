// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const { map, calibrate } = vi.hoisted(() => ({ map: {} as any, calibrate: vi.fn((x:number,y:number,...mapNames:string[]) => { void mapNames; return [y,x]; }) }));
vi.mock('react-leaflet', () => ({ useMap: () => map }));
vi.mock('leaflet', () => ({ default: { DomUtil: { create: (tag:string) => document.createElement(tag), setPosition: vi.fn() } } }));
vi.mock('../utils/coordinate', () => ({ toCalibratedCoords: calibrate, telemetryImageScale: () => 1 }));
import { TelemetryCanvasLayer } from '../components/map/telemetry/TelemetryCanvasLayer';
let pane: HTMLDivElement;
let context: Record<string, any>;
let callbacks: Map<number, FrameRequestCallback>;
let id: number;
const player = { name:'Player', x:0, y:200, health:100, isEnemy:false };
const data = (extra = {}) => ({ events:[], currentStates:{Player:player}, currentTimeMs:1000, zoneEvents:[{relativeTimeMs:0}], mapName:'Baltic_Main', nickname:'Other', showPlayerNames:true, ...extra });
function frame() {
  const pending = [...callbacks.values()]; callbacks.clear();
  act(() => pending.forEach(callback => callback(1000)));
}
beforeEach(() => {
  id=0; callbacks=new Map(); pane=document.createElement('div'); document.body.append(pane);
  context=new Proxy({} as Record<string,any>, {get(target,key:string) { return target[key] ??= vi.fn(); }});
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(context as any);
  vi.stubGlobal('requestAnimationFrame',(cb:FrameRequestCallback)=>{callbacks.set(++id,cb);return id;});
  vi.stubGlobal('cancelAnimationFrame',(key:number)=>callbacks.delete(key));
  Object.assign(map,{getPane:()=>pane,getSize:()=>({x:400,y:300}),getZoom:()=>1,
    containerPointToLayerPoint:(p:any)=>p,latLngToContainerPoint:([y,x]:number[])=>({x,y}),on:vi.fn(),off:vi.fn(),
    getContainer:()=>pane});
  calibrate.mockClear();
});
afterEach(()=>{cleanup();pane.remove();vi.restoreAllMocks();vi.unstubAllGlobals();});
describe('live telemetry canvas state',()=>{
  it('draws players when blue-zone coordinates are missing and updates labels/map without remounting',()=>{
    const view=render(React.createElement(TelemetryCanvasLayer,{telemetryData:data()})); frame();
    expect(context.fillText).toHaveBeenCalledWith('Player',0,179);
    const canvas=pane.querySelector('canvas');
    context.fillText.mockClear();
    // 이름 자동 표시: 아군은 남고, 아군과 교전 기록이 없는 적은 숨긴다.
    view.rerender(React.createElement(TelemetryCanvasLayer,{telemetryData:data({showPlayerNames:false,mapName:'Desert_Main'})})); frame();
    expect(pane.querySelector('canvas')).toBe(canvas);
    expect(context.fillText).toHaveBeenCalledWith('Player',0,179);
    context.fillText.mockClear();
    view.rerender(React.createElement(TelemetryCanvasLayer,{telemetryData:data({showPlayerNames:false,mapName:'Desert_Main',currentStates:{Player:{...player,isEnemy:true}}})})); frame();
    expect(context.fillText).not.toHaveBeenCalled();
    expect(calibrate).toHaveBeenLastCalledWith(0,200,'Desert_Main');
    view.rerender(React.createElement(TelemetryCanvasLayer,{telemetryData:data({hiddenPlayers:[' PLAYER ']})}));
    context.arc.mockClear(); frame(); expect(context.arc).not.toHaveBeenCalled();
    view.unmount(); expect(pane.querySelector('canvas')).toBeNull(); expect(callbacks.size).toBe(0);
  });
  it('labels enemies that fought the squad within the last 20 seconds in auto name mode',()=>{
    const enemy = { name:'Enemy', x:0, y:200, health:100, isEnemy:true };
    const fought = data({ showPlayerNames:false, teamNames:['Mate'], currentStates:{Enemy:enemy},
      events:[{ type:'damage', damage:10, relativeTimeMs:900, attackerName:'Enemy', victimName:'Mate' }] });
    render(React.createElement(TelemetryCanvasLayer,{telemetryData:fought})); frame();
    expect(context.fillText).toHaveBeenCalledWith('Enemy',0,179);
  });
  it("낮은 화면에서도 지도 밖 재생바 높이를 이중으로 보정하지 않는다", () => {
    vi.stubGlobal("innerHeight", 375);
    const panel = document.createElement("div");
    panel.dataset.replayPanel = "";
    pane.append(panel);
    vi.spyOn(panel, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 160, 400, 100));
    Object.assign(map, {panTo:vi.fn(), setView:vi.fn(), getSize:()=>({x:400,y:300,divideBy:(n:number)=>({x:400/n,y:300/n})})});
    render(React.createElement(TelemetryCanvasLayer,{telemetryData:data({followPlayer:"player"})}));
    frame();
    expect(map.setView).toHaveBeenCalledWith([200,0],1,{animate:true});
    expect(map.panTo).toHaveBeenCalledWith([200,0],{animate:false});
  });
  it('zooms to the followed player, keeps it centered, and cancels following on drag',()=>{
    const onFollowCancel = vi.fn();
    Object.assign(map,{ panTo:vi.fn(), setView:vi.fn(), getSize:()=>({x:400,y:300,divideBy:(n:number)=>({x:400/n,y:300/n})}) });
    render(React.createElement(TelemetryCanvasLayer,{telemetryData:data({ followPlayer:'player', onFollowCancel })})); frame();
    expect(map.setView).toHaveBeenCalledWith([200,0],1,{animate:true});
    expect(map.panTo).toHaveBeenCalledWith([200,0],{animate:false});
    const dragStart = map.on.mock.calls.find(([name]:[string]) => name === 'dragstart')?.[1];
    dragStart();
    expect(onFollowCancel).toHaveBeenCalledOnce();
  });
  it('zooms out while the followed player drives and stops when the user zooms by hand',()=>{
    vi.spyOn(performance,'now').mockReturnValue(10_000);
    const onAutoZoomCancel = vi.fn();
    Object.assign(map,{ panTo:vi.fn(), setView:vi.fn(), getSize:()=>({x:400,y:300,divideBy:(n:number)=>({x:400/n,y:300/n})}) });
    // 4초에 120m(30m/s): 화면 폭 400px에 2km를 담는 줌 log2(400/2000)≈-2.3 → -2
    const events = [
      { type:'position', name:'Player', relativeTimeMs:0, x:0, y:200 },
      { type:'position', name:'Player', relativeTimeMs:4000, x:120, y:200 },
    ];
    render(React.createElement(TelemetryCanvasLayer,{telemetryData:data({ events, currentTimeMs:4000, currentStates:{Player:{...player,x:120}},
      followPlayer:'player', autoZoom:true, onAutoZoomCancel })})); frame();
    expect(map.setView).toHaveBeenCalledWith(expect.anything(),-2,{animate:true});
    pane.dispatchEvent(new Event('wheel'));
    expect(onAutoZoomCancel).toHaveBeenCalledOnce();
  });
  it('dims enemies outside the estimated vision range of the followed player and hides their names',()=>{
    const near = { name:'Near', x:100, y:200, health:100, isEnemy:true };
    const far = { name:'Far', x:400, y:200, health:100, isEnemy:true };
    const states = { Player:player, Near:near, Far:far };
    Object.assign(map,{ panTo:vi.fn(), setView:vi.fn(), getSize:()=>({x:400,y:300,divideBy:(n:number)=>({x:400/n,y:300/n})}) });
    render(React.createElement(TelemetryCanvasLayer,{telemetryData:data({ currentStates:states, followPlayer:'player', showVision:true })})); frame();
    expect(context.fillText).toHaveBeenCalledWith('Near',100,179);
    expect(context.fillText).not.toHaveBeenCalledWith('Far',400,179);
  });
  it('turns auto zoom off for keyboard, box, double-click and pinch zoom but not for plain clicks',()=>{
    const onAutoZoomCancel = vi.fn();
    Object.assign(map,{ panTo:vi.fn(), setView:vi.fn(), getSize:()=>({x:400,y:300,divideBy:(n:number)=>({x:400/n,y:300/n})}) });
    render(React.createElement(TelemetryCanvasLayer,{telemetryData:data({ followPlayer:'player', autoZoom:true, onAutoZoomCancel })})); frame();
    pane.dispatchEvent(new MouseEvent('mousedown',{ shiftKey:false }));
    pane.dispatchEvent(new KeyboardEvent('keydown',{ key:'a' }));
    expect(onAutoZoomCancel).not.toHaveBeenCalled();
    pane.dispatchEvent(new KeyboardEvent('keydown',{ key:'+' }));
    pane.dispatchEvent(new MouseEvent('mousedown',{ shiftKey:true }));
    pane.dispatchEvent(new MouseEvent('dblclick'));
    const pinch = new Event('touchstart') as any; pinch.touches = [{},{}]; pane.dispatchEvent(pinch);
    const tap = new Event('touchstart') as any; tap.touches = [{}]; pane.dispatchEvent(tap);
    expect(onAutoZoomCancel).toHaveBeenCalledTimes(4);
  });
  it('waits for a running zoom animation and holds a new auto zoom for 1.5 seconds',()=>{
    const now = vi.spyOn(performance,'now').mockReturnValue(10_000);
    Object.assign(map,{ panTo:vi.fn(), setView:vi.fn(), getSize:()=>({x:400,y:300,divideBy:(n:number)=>({x:400/n,y:300/n})}) });
    const events = [
      { type:'position', name:'Player', relativeTimeMs:0, x:0, y:200 },
      { type:'position', name:'Player', relativeTimeMs:4000, x:120, y:200 },
    ];
    const view = render(React.createElement(TelemetryCanvasLayer,{telemetryData:data({ events, currentTimeMs:4000, currentStates:{Player:{...player,x:120}}, followPlayer:'player', autoZoom:true })}));
    const handler = (name:string) => map.on.mock.calls.find(([key]:[string]) => key === name)?.[1];
    handler('zoomstart')();
    frame();
    // 애니메이션 중에는 자동 줌을 요청하지 않는다(따라가기 시작 setView만 있음).
    expect(map.setView.mock.calls.filter((call:any[]) => call[1] === -2)).toHaveLength(0);
    handler('zoomend')();
    view.rerender(React.createElement(TelemetryCanvasLayer,{telemetryData:data({ events, currentTimeMs:4001, currentStates:{Player:{...player,x:120}}, followPlayer:'player', autoZoom:true })})); frame();
    expect(map.setView.mock.calls.filter((call:any[]) => call[1] === -2)).toHaveLength(1);
    // 줌이 그대로(1)라 다음 프레임도 목표 -2지만, 1.5초 안에는 다시 바꾸지 않는다.
    now.mockReturnValue(11_000);
    view.rerender(React.createElement(TelemetryCanvasLayer,{telemetryData:data({ events, currentTimeMs:4002, currentStates:{Player:{...player,x:120}}, followPlayer:'player', autoZoom:true })})); frame();
    expect(map.setView.mock.calls.filter((call:any[]) => call[1] === -2)).toHaveLength(1);
    now.mockReturnValue(11_600);
    view.rerender(React.createElement(TelemetryCanvasLayer,{telemetryData:data({ events, currentTimeMs:4003, currentStates:{Player:{...player,x:120}}, followPlayer:'player', autoZoom:true })})); frame();
    expect(map.setView.mock.calls.filter((call:any[]) => call[1] === -2)).toHaveLength(2);
  });
  it('hides names in a vehicle full of unknown enemies and dims effects between unknown enemies',()=>{
    Object.assign(map,{ panTo:vi.fn(), setView:vi.fn(), getSize:()=>({x:400,y:300,divideBy:(n:number)=>({x:400/n,y:300/n})}) });
    const farA = { name:'FarA', x:400, y:200, health:100, isEnemy:true, isInVehicle:true, vehicleId:'uaz-1' };
    const farB = { name:'FarB', x:400, y:200, health:100, isEnemy:true, isInVehicle:true, vehicleId:'uaz-1' };
    const farC = { name:'FarC', x:420, y:210, health:100, isEnemy:true };
    const events = [{ type:'throw', relativeTimeMs:900, name:'FarC', throwable:'smoke', x:420, y:210 }];
    const states = { Player:player, FarA:farA, FarB:farB, FarC:farC };
    const view = render(React.createElement(TelemetryCanvasLayer,{telemetryData:data({ events, currentStates:states, followPlayer:'player', showVision:true })})); frame();
    expect(context.fillText).not.toHaveBeenCalledWith('FarA',expect.anything(),expect.anything());
    expect(context.fillText).not.toHaveBeenCalledWith('연막',expect.anything(),expect.anything());
    context.fillText.mockClear();
    view.rerender(React.createElement(TelemetryCanvasLayer,{telemetryData:data({ events, currentStates:states, followPlayer:'player', showVision:false })})); frame();
    expect(context.fillText).toHaveBeenCalledWith('FarA',expect.anything(),expect.anything());
    expect(context.fillText).toHaveBeenCalledWith('연막',420,236);
  });
  it('draws throws at the thrower, blasts at the victim, and hit lines from exact damage coordinates',()=>{
    const events = [
      { type:'throw', relativeTimeMs:900, name:'Enemy', throwable:'smoke', weapon:'item_weapon_smokebomb_c', x:10, y:20 },
      { type:'damage', damage:10, relativeTimeMs:950, attackerName:'Enemy', victimName:'Player', cause:'grenade', x:30, y:40, attackerX:1, attackerY:2 },
      { type:'damage', damage:10, relativeTimeMs:990, attackerName:'Enemy', victimName:'Player', cause:'gun', x:50, y:60, attackerX:70, attackerY:80 },
      { type:'damage', damage:0, relativeTimeMs:991, attackerName:'Enemy', victimName:'Player', cause:'gun', x:30, y:40, attackerX:71, attackerY:81 },
      { type:'damage', damage:10, relativeTimeMs:992, attackerName:'Enemy', victimName:'Player', x:30, y:40, attackerX:72, attackerY:82 },
      { type:'damage', damage:10, relativeTimeMs:995, attackerName:'Player', victimName:'Player', cause:'zone', x:90, y:90, attackerX:90, attackerY:90 },
      { type:'damage', damage:10, relativeTimeMs:996, attackerName:'Enemy', victimName:'Player', cause:'bleed', x:91, y:91, attackerX:92, attackerY:92 },
      { type:'smoke', relativeTimeMs:990, name:'Enemy', x:500, y:500, isEstimated:true },
      { type:'damage', damage:10, relativeTimeMs:980, attackerName:'Self', victimName:'Self', cause:'grenade', x:300, y:310, attackerX:300, attackerY:310 },
    ];
    render(React.createElement(TelemetryCanvasLayer,{telemetryData:data({ events, showPlayerNames:false })})); frame();
    // 투척: 던진 위치(10,20)에 종류 라벨. 착탄 추정 위치는 그리지 않는다.
    expect(context.fillText).toHaveBeenCalledWith('연막',10,46);
    expect(context.fillText).toHaveBeenCalledWith('수류탄 피해',30,68);
    // 자기 수류탄에 맞은 피해도 실제 폭발 피해 위치로 표시한다.
    expect(context.fillText).toHaveBeenCalledWith('수류탄 피해',300,338);
    // 명중선: 피해 이벤트의 공격자 좌표(70,80) → 피해자 좌표(50,60)
    expect(context.moveTo).toHaveBeenCalledWith(70,80);
    expect(context.lineTo).toHaveBeenCalledWith(50,60);
    expect(context.arc).toHaveBeenCalledWith(30,40,7,0,Math.PI*2);
    // 무피해·원인 미상·자기 피해·출혈은 선을 그리지 않는다.
    expect(context.moveTo).not.toHaveBeenCalledWith(71,81);
    expect(context.moveTo).not.toHaveBeenCalledWith(72,82);
    expect(context.moveTo).not.toHaveBeenCalledWith(90,90);
    expect(context.moveTo).not.toHaveBeenCalledWith(92,92);
    // 예전 데이터의 추정 연막(500,500)은 그리지 않는다.
    expect(context.arc.mock.calls.some(([x,y]:number[]) => x === 500 && y === 500)).toBe(false);
  });
  it('moves an overlapping name label up instead of drawing it on top of another one',()=>{
    const mate = { name:'Mate', x:0, y:200, health:100, isEnemy:false };
    render(React.createElement(TelemetryCanvasLayer,{telemetryData:data({ currentStates:{ Player:player, Mate:mate } })})); frame();
    const labelYs = context.fillText.mock.calls.filter(([text]:[string]) => text === 'Player' || text === 'Mate').map(([, , y]:number[]) => y);
    expect(labelYs.sort((a:number, b:number) => a - b)).toEqual([164, 179]);
  });
  it('applies combat and shot switches immediately and does not draw future effects',()=>{
    const events=[{type:'kill',x:0,y:100,relativeTimeMs:900},{type:'shot',x:0,y:100,relativeTimeMs:900}];
    const view=render(React.createElement(TelemetryCanvasLayer,{telemetryData:data({currentStates:{},events})})); frame();
    expect(context.arc).toHaveBeenCalledTimes(3);
    context.arc.mockClear();
    view.rerender(React.createElement(TelemetryCanvasLayer,{telemetryData:data({currentStates:{},events,showCombatDots:false,showShotDots:false})})); frame();
    expect(context.arc).not.toHaveBeenCalled();
    view.rerender(React.createElement(TelemetryCanvasLayer,{telemetryData:data({currentStates:{},events,currentTimeMs:800})})); frame();
    expect(context.arc).not.toHaveBeenCalled();
  });
  it('clears the old frame while inactive',()=>{
    const view=render(React.createElement(TelemetryCanvasLayer,{telemetryData:data()})); frame();
    context.clearRect.mockClear();context.arc.mockClear();
    view.rerender(React.createElement(TelemetryCanvasLayer,{telemetryData:data({isActive:false})})); frame();
    expect(context.clearRect).toHaveBeenCalled();expect(context.arc).not.toHaveBeenCalled();
  });
});
