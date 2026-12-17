import { loadMsgpack } from "#lib/utils/msgpack.js";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ fetch }) => {
  const [classificationOptions, keywordOptions] = await Promise.all([
    loadMsgpack(fetch, "/api/get-security-options", {
      query: { table: "classification" },
    }),
    loadMsgpack(fetch, "/api/get-security-options", {
      query: { table: "keyword" },
    }),
  ]);

  return {
    classification: classificationOptions,
    keyword: keywordOptions,
  };
};
