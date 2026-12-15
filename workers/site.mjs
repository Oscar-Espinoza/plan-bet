import app from "../.svelte-kit/cloudflare/_worker.js";

// Run before SvelteKit and ASSETS, including on old invite and image URLs.
// Assign the hostname, never resolve an untrusted path as a relative URL.
export default {
  fetch(request, env, context) {
    const url = new URL(request.url);
    if (
      url.hostname === "matchday.tendo.ar" &&
      env.PUBLIC_SITE_URL === "https://telodije.tendo.ar"
    ) {
      url.host = "telodije.tendo.ar";
      url.protocol = "https:";
      url.port = "";
      return new Response(null, {
        status: 301,
        headers: {
          Location: url.href,
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
        },
      });
    }
    return app.fetch(request, env, context);
  },
};
