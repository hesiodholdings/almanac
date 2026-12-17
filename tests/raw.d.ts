// Text files imported with Vite's ?raw suffix arrive as one string.
declare module "*?raw" {
  const text: string;
  export default text;
}
