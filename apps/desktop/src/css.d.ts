// Side-effect stylesheet imports (approved-V2 leaf loads its namespaced CSS
// through the app's <link> pipeline; bundlers stub the specifier via the
// 'empty' loader, so this declaration is typecheck-only).
declare module '*.css' {
  const url: string;
  export default url;
}
