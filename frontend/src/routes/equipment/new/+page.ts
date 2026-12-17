import { loadMsgpack } from "#lib/utils/msgpack.js";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ fetch }) => {
  const fetchTable = (table: string) =>
    loadMsgpack(fetch, "/api/get-security-options", { query: { table } });

  const [classification, keyword, releasability] = await Promise.all([
    fetchTable("classification"),
    fetchTable("keyword"),
    fetchTable("partner"),
  ]);
  return { classification, keyword, releasability };
};
