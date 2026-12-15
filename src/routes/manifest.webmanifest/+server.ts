import { appBaseUrl } from "#lib/server/email";
import { json } from "@sveltejs/kit";
import { productName } from "#lib/shared/brand";
export function GET() {
  return json(
    {
      name: productName,
      short_name: productName,
      start_url: appBaseUrl() + "/",
      scope: appBaseUrl() + "/",
      id: appBaseUrl() + "/",
      display: "standalone",
      background_color: "#07111a",
      theme_color: "#07111a",
      icons: [{ src: "/icon.png", sizes: "64x64", type: "image/png" }],
    },
    { headers: { "Content-Type": "application/manifest+json" } },
  );
}
