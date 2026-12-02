import { createContext } from "@ramonda/core";

/** Read by `Badge`: the rules resolve what a consumer reads, asking the checker as they go. */
export const [ThemeProvider, ThemeConsumer] = createContext({ tone: "light", sizes: [1, 2, 3] });
