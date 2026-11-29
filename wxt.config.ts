import tailwindcss from "@tailwindcss/vite";
import { loadEnv } from "vite";
import { defineConfig } from "wxt";
import { EXTENSION_AUTH_PATH } from "./lib/auth/handshake";

function resolveUrls(mode: string, root: string) {
  const env = loadEnv(mode, root, "WXT_");
  const isDev = mode === "development";
  const siteUrl = env.WXT_SITE_URL || (isDev ? "http://localhost:3000" : "https://instarchiver.net");
  const apiUrl = env.WXT_API_URL || (isDev ? "http://localhost:8000" : "https://api.instarchiver.net");

  return {
    siteOrigin: new URL(siteUrl).origin,
    apiOrigin: new URL(apiUrl).origin,
  };
}

export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  vite: () => ({
    plugins: [tailwindcss()],
  }),
  manifest: ({ mode }) => {
    const { apiOrigin } = resolveUrls(mode, process.cwd());
    const iconSet = {
      16: "icon/16.png",
      32: "icon/32.png",
      48: "icon/48.png",
      128: "icon/128.png",
    };

    return {
      name: "Instarchiver",
      description: "Archive Instagram posts directly to your Instarchiver account.",
      permissions: ["storage"],
      host_permissions: [`${apiOrigin}/*`],
      icons: iconSet,
      action: {
        default_title: "Instarchiver",
        default_icon: iconSet,
      },
    };
  },
  hooks: {
    "entrypoints:resolved": (wxt, entrypoints) => {
      const { siteOrigin } = resolveUrls(wxt.config.mode, wxt.config.root);
      const matchPattern = `${siteOrigin}${EXTENSION_AUTH_PATH}`;
      for (const ep of entrypoints) {
        if (ep.type === "content-script" && ep.name === "extension-auth") {
          ep.options.matches = [matchPattern];
        }
      }
    },
  },
});
