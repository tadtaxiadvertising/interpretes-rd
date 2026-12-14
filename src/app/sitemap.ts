import type { MetadataRoute } from "next";

// Deliberate allowlist: never enumerate candidates, accounts or portal records.
export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: "https://interpretes.rd.ibusiness.com.do/" },
    { url: "https://interpretes.rd.ibusiness.com.do/postular" },
  ];
}
