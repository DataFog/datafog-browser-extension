// Wrangler's Text and Data modules, configured in wrangler.jsonc.
declare module "*.css" {
  const css: string;
  export default css;
}
declare module "*.woff2" {
  const bytes: ArrayBuffer;
  export default bytes;
}
declare module "*.txt" {
  const text: string;
  export default text;
}
