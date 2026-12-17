"use client";

import { useSyncExternalStore } from "react";

const CHANGE_EVENT = "bgms:url-param";
const subscribe = (onChange: () => void) => {
  window.addEventListener("popstate", onChange);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("popstate", onChange);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
};
const currentSearch = () => window.location.search;
// 서버 렌더와 hydration은 기본값으로 그리고, 직후 주소 값으로 다시 그린다.
const serverSearch = () => "";

// 허용 목록 밖의 값은 기본값으로 읽는다. 기본값으로 되돌리면 주소에서 지운다.
export function readUrlParam<T extends string>(params: Pick<URLSearchParams, "get">, key: string, fallback: T, allowed?: readonly T[]): T {
  const value = params.get(key);
  if (value === null || (allowed && !allowed.includes(value as T))) return fallback;
  return value as T;
}

export function writeUrlParam(search: string, key: string, value: string, fallback: string): string {
  const params = new URLSearchParams(search);
  if (value === fallback) params.delete(key);
  else params.set(key, value);
  const query = params.toString();
  return query ? `?${query}` : "";
}

// 도감·메타 화면의 탭과 필터를 주소에 담아 탭 이동, 새로고침, 링크 공유에도 유지한다.
export function useUrlParam<T extends string>(key: string, fallback: T, allowed?: readonly T[]): [T, (value: T) => void] {
  const search = useSyncExternalStore(subscribe, currentSearch, serverSearch);
  const value = readUrlParam(new URLSearchParams(search), key, fallback, allowed);
  const setValue = (next: T) => {
    const { pathname, search, hash } = window.location;
    window.history.replaceState(null, "", `${pathname}${writeUrlParam(search, key, next, fallback)}${hash}`);
    window.dispatchEvent(new Event(CHANGE_EVENT));
  };
  return [value, setValue];
}
