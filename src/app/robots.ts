import type { MetadataRoute } from "next";

// Keep HTML routes crawlable so search engines can read their noindex metadata.
// API responses are not public search content. Robots directives are not auth.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/api/"] },
    sitemap: "https://interpretes.rd.ibusiness.com.do/sitemap.xml",
  };
}
