// @ts-nocheck
import { SourceMapGenerator } from "source-map";
import { transformWithOxc } from "vite";
import { VFile } from "vfile";
import remarkGfm from "remark-gfm";
import rehypeRaw from "rehype-raw";
import rehypeSlug from "rehype-slug";
import rehypeAddClasses from "rehype-class-names";
import { createFormatAwareProcessors } from "@mdx-js/mdx/internal-create-format-aware-processors";
import mdxToStories from "./mdx-to-stories.js";

/**
 * @param {string} code
 * @return {string}
 */
const unknownBackticks = (code) => {
  const lines = code.split("\n");
  const newLines = [...lines];
  let hits = 0;
  let knownBlock = false;
  lines.forEach((line, lineNumber) => {
    if (line.startsWith("```") && line.length > 3) {
      knownBlock = true;
      return;
    }
    if (line === "```") {
      if (knownBlock) {
        knownBlock = false;
        return;
      }
      hits++;
      if (hits & 1) {
        newLines[lineNumber] = "```unknown";
      }
    }
  });
  return newLines.join("\n");
};

/**
 * @param {any} opts
 * @return {any}
 */
function mdxPlugin(opts) {
  /** @type any */
  let reactPluginTransform;
  let usesReactPluginBabel;
  let usesReactPluginSwc;
  const isDev = opts.mode === "development";
  const { process } = createFormatAwareProcessors({
    SourceMapGenerator,
    development: isDev,
    providerImportSource: "@ladle/react",
    jsx: true,
    remarkPlugins: [remarkGfm],
    rehypePlugins: [rehypeSlug, [rehypeAddClasses, { "*": "ladle-markdown" }]],
  });

  const markdownProcessor = createFormatAwareProcessors({
    format: "md",
    providerImportSource: "@ladle/react",
    remarkPlugins: [remarkGfm],
    rehypePlugins: [
      rehypeRaw,
      rehypeSlug,
      [rehypeAddClasses, { "*": "ladle-markdown" }],
    ],
  });

  return {
    name: "ladle:stories-mdx",
    enforce: "pre",
    configResolved: ({ plugins }) => {
      const reactPluginBabel = plugins.find(
        (p) => p.name === "vite:react-babel",
      );
      reactPluginTransform =
        typeof reactPluginBabel?.transform === "function"
          ? reactPluginBabel.transform
          : undefined;
      usesReactPluginBabel = Boolean(reactPluginBabel);
      usesReactPluginSwc = plugins.some((p) => p.name === "vite:react-swc");
    },
    async transform(value, path) {
      const [filepath, querystring = ""] = path.split("?");
      if (path.endsWith(".md") || path.endsWith(".mdx")) {
        value = unknownBackticks(value);
      }
      const file = new VFile({ value, path });
      if (path.endsWith(".md")) {
        const compiled = await markdownProcessor.process(file);
        return { code: String(compiled.value), map: compiled.map };
      }
      if (path.endsWith(".mdx")) {
        const compiled = await process(file);
        let code = String(compiled.value);

        if (filepath.endsWith(".stories.mdx")) {
          // AST transform from MDX compiler output into CSF
          code = await mdxToStories(String(compiled.value), filepath);
        }

        // in prod mode, we don't need any JSX-dev transforms
        // just using esbuild to compile JSX away
        if (!isDev) {
          return (
            await transformWithOxc(code, filepath.replace(".mdx", ".jsx"), {
              jsx: { runtime: "automatic" },
            })
          ).code;
        }

        // trick esbuild and vitejs/plugin-react into compiling it as jsx
        const filename = `${filepath}${
          querystring ? "&ext=.jsx" : "?ext=.jsx"
        }`;
        if (!usesReactPluginSwc && !usesReactPluginBabel) {
          throw new Error(
            `You need to install and use @vitejs/plugin-react-swc or @vitejs/plugin-react so ${filename} can be compiled.`,
          );
        }
        // Match the previous esbuild default (classic runtime) so the output
        // stays identical for the @vitejs/plugin-react (babel) pipeline.
        const transformed = await transformWithOxc(code, filename, {
          jsx: { runtime: "classic" },
        });
        if (reactPluginTransform) {
          return await reactPluginTransform(
            transformed.code,
            filepath.replace(".mdx", ".jsx"),
          );
        }
        if (usesReactPluginBabel) {
          return transformed.code;
        }
        return { code, map: compiled.map };
      }
    },
  };
}

export default mdxPlugin;
