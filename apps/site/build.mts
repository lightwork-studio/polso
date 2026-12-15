import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const source = import.meta.dirname;
const repository = "https://github.com/lightwork-studio/polso";

/** The site's pages. App Store Connect links to privacy.html and support.html. */
export const pages = ["index.html", "privacy.html", "support.html", "impressum.html"];

/** Files served as they are, by their published name. */
const assets = {
  "style.css": join(source, "style.css"),
  "icon.svg": join(source, "../../assets/icon.svg"),
  "apple-touch-icon.png": join(source, "../mobile/assets/icon.png"),
};

/**
 * Builds the site into `output`, starting empty so a removed file can't linger. Links to the
 * source on GitHub point at `revision`, the commit being published.
 */
export async function buildSite(
  output = join(source, "dist"),
  revision = process.env.POLSO_SITE_SOURCE_REVISION ?? "main",
) {
  if (revision !== "main" && !/^[0-9a-f]{40}$/.test(revision)) {
    throw new Error("Expected a full source commit SHA for the site");
  }
  const html = await Promise.all(
    pages.map(async (page) => ({
      page,
      contents: (await readFile(join(source, page), "utf8")).replaceAll(
        new RegExp(`${repository}/(tree|blob)/main`, "g"),
        (_url, kind) => `${repository}/${kind}/${revision}`,
      ),
    })),
  );
  await rm(output, { recursive: true, force: true });
  await mkdir(output, { recursive: true });
  await Promise.all([
    ...Object.entries(assets).map(([name, path]) => copyFile(path, join(output, name))),
    ...html.map(({ page, contents }) => writeFile(join(output, page), contents)),
  ]);
}

if (import.meta.main) await buildSite();
