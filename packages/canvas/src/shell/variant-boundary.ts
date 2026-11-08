export function parseCommand(value: string): readonly [string, ...string[]] {
  const args: string[] = [];
  let word = "",
    quote: "'" | '"' | undefined,
    escapedCharacter = false,
    started = false;
  for (const character of value) {
    if (escapedCharacter) {
      word += character;
      escapedCharacter = false;
      started = true;
    } else if (character === "\\" && quote !== "'") escapedCharacter = true;
    else if (quote) {
      if (character === quote) quote = undefined;
      else word += character;
    } else if (character === "'" || character === '"') {
      quote = character;
      started = true;
    } else if (/\s/.test(character)) {
      if (started) {
        args.push(word);
        word = "";
        started = false;
      }
    } else {
      word += character;
      started = true;
    }
  }
  if (quote || escapedCharacter)
    throw new Error("Close command quotes and escapedCharacters");
  if (started) args.push(word);
  if (
    !args.length ||
    args.length > 64 ||
    args.some(
      (arg) =>
        !arg ||
        arg.length > 4096 ||
        arg.includes("\0") ||
        ["&&", "||", "|", ";", ">", "<"].includes(arg),
    )
  )
    throw new Error(
      "Enter one executable and its arguments; shell operators are unsupported",
    );
  return args as [string, ...string[]];
}
