import { loadMsgpack } from "#lib/utils/msgpack.js";
import type {
  ClassificationId,
  ReleasabilityId,
  SecurityKeywordId,
} from "#lib/utils/brand.js";
import type { SelectOption } from "#lib/utils/types.js";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ fetch }) => {
  const fetchTable = <T>(table: string) =>
    loadMsgpack<{ options: SelectOption<T>[] }>(
      fetch,
      "/api/get-security-options",
      { query: { table } },
    );

  const [classification, keyword, releasability] = await Promise.all([
    fetchTable<ClassificationId>("classification"),
    fetchTable<SecurityKeywordId>("keyword"),
    fetchTable<ReleasabilityId>("partner"),
  ]);
  return { classification, keyword, releasability };
};
