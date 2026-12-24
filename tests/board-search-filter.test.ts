import { expect, it } from "vitest";
import { boardSearchFilter } from "@/lib/board/searchFilter";

it.each([
  ["에란겔, 론도", '"%에란겔, 론도%"'],
  ["패치(44.2)", '"%패치(44.2)%"'],
  ['a"b\\c', '"%a\\"b\\\\c%"'],
])("검색어 %s의 구분자를 값 안에 가둔다", (query, value) => {
  expect(boardSearchFilter(query)).toBe(`title.ilike.${value},content.ilike.${value}`);
});
