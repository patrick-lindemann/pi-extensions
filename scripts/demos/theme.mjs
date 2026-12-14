// A small truecolor palette for rendering fixture output outside an interactive terminal.
const colors = {
  dim: "167;181;202",
  muted: "171;183;206",
  success: "103;222;189",
  warning: "251;190;102",
  accent: "134;185;255",
  text: "234;242;255",
};

export const theme = {
  fg: (key, text) => `\x1b[38;2;${colors[key]}m${text}\x1b[39m`,
  bold: (text) => `\x1b[1m${text}\x1b[22m`,
  bg: (_key, text) => `\x1b[48;2;43;75;114m${text}\x1b[49m`,
};
