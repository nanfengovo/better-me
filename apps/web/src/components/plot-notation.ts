import { tokenizeFormula } from "@better-me/agent-contracts";

const greek = /^(?:alpha|beta|gamma|delta|epsilon|theta|lambda|mu|nu|pi|rho|sigma|phi|omega)$/u;
export function plotSymbol(name: string) {
  const parts = /^([a-zA-Z]+)(?:_?([0-9]+)|_([a-zA-Z]+))?$/u.exec(name);
  if (!parts) return /^[a-zA-Z][a-zA-Z0-9_]{0,11}$/u.test(name)
    ? "\\mathrm{" + name.replaceAll("_", "\\_") + "}" : "";
  const [, base, digits, sub] = parts;
  const symbol = greek.test(base!) ? "\\" + base : base!.length === 1 ? base! : "\\mathrm{" + base + "}";
  return symbol + (digits || sub ? "_{" + (digits ?? sub) + "}" : "");
}

function scalar(value: number) {
  const number = String(value).replace(/e\+?(-?\d+)$/u, "\\times 10^{$1}");
  return value < 0 ? "(" + number + ")" : number;
}

// Display projection of an already validated expression. Share tokens with
// the evaluator so names and decimal boundaries cannot change in the UI.
export function plotNotation(expression: string, values?: Readonly<Record<string,number>>) {
  const tokens = tokenizeFormula(expression) ?? [];
  let pos = 0;
  const peek = () => {
    const tok = tokens[pos];
    return tok?.type === "comma" ? "," : tok?.value;
  };
  function primary(): string {
    const token = tokens[pos++];
    if (!token || token.type === "comma") return "";
    if (token.type === "number") return scalar(token.value);
    if (token.type === "op") return token.value + primary();
    if (token.type === "paren") {
      const inner = sum();
      pos++;
      return "(" + inner + ")";
    }
    const name = token.value;
    if (peek() !== "(") {
      return values && Object.hasOwn(values,name) ? scalar(values[name]!) : plotSymbol(name);
    }
    pos++;
    const args = [sum()];
    while (peek() === ",") { pos++; args.push(sum()); }
    pos++;
    if (name === "sqrt") return "\\sqrt{" + args[0] + "}";
    const fn = /^(sin|cos|min|max)$/u.test(name) ? "\\" + name : "\\operatorname{" + name + "}";
    const degrees = values && /^(sin|cos)$/u.test(name);
    if (degrees && !/^\d+(?:\.\d+)?$/u.test(args[0]!)) args[0]="("+args[0]+")";
    return fn + "(" + args.join(",") + (degrees ? "^{\\circ}" : "") + ")";
  }
  function product() {
    let parts = [primary()];
    const join = () => {
      if (values) return parts.join(" \\times ");
      const factors: string[] = [];
      for (let i = 0; i < parts.length; i++) {
        const factor = parts[i]!;
        if (factor === parts[i+1] && !/^[+-]/u.test(factor)) {
          factors.push("{" + factor + "}^{2}");
          i++;
        } else factors.push(factor);
      }
      return factors.join(" \\cdot ");
    };
    while (peek() === "*" || peek() === "/") {
      const divide = peek() === "/";
      pos++;
      const next = primary();
      if (divide) parts = ["\\frac{" + join() + "}{" + next + "}"];
      else parts.push(next);
    }
    return join();
  }
  function sum() {
    let output = product();
    while (peek() === "+" || peek() === "-") {
      const op = peek();
      pos++;
      output += " " + op + " " + product();
    }
    return output;
  }
  return sum();
}
