// PostgREST or() 안에서는 쉼표·괄호가 구분자라 값을 큰따옴표로 감싸고 따옴표와 역슬래시를 이스케이프한다.
export function boardSearchFilter(query: string): string {
  const pattern = `"%${query.replace(/[\\"]/g, "\\$&")}%"`;
  return `title.ilike.${pattern},content.ilike.${pattern}`;
}
