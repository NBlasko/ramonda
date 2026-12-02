// Each `@@( … )` is a style block: real CSS for one element, compiled to classes at build time.
// `$color.accent` and the rest are the tokens declared in ramonda.css.ts. The app's shell and every
// page use these blocks, so they are written once, in a module of their own that each one imports.
export const spin = @@keyframes(
  to {
    transform: rotate(360deg);
  }
);

export const page = @@(
  min-height: $size.screen;
  background-color: $color.page;
  color: $color.text;
);

export const column = @@(
  box-sizing: border-box;
  max-width: $size.column;
  margin: 0 auto;
  padding: $space.l;
  text-align: center;
);

export const nav = @@(
  display: flex;
  gap: $space.m;
  justify-content: center;
);

export const link = @@(
  color: $color.accent;
  font-weight: 600;
  text-decoration: none;
  &:hover {
    text-decoration: underline;
  }
);

export const card = @@(
  box-sizing: border-box;
  max-width: $size.card;
  margin: $space.l auto;
  padding: $space.xl;
  background-color: $color.surface;
  border: $size.line solid $color.line;
  border-radius: $radius.l;
);

export const mark = @@(
  display: block;
  margin: 0 auto $space.m;
  color: $color.accent;
  animation: $(spin) 9000ms linear infinite;
  @media (prefers-reduced-motion: reduce) {
    animation: none;
  }
);

export const title = @@(
  margin: 0;
  font-size: $font.l;
);

export const tagline = @@(
  margin: $space.s 0 $space.l;
  color: $color.muted;
  line-height: 1.6;
);

export const button = @@(
  font: inherit;
  font-weight: 600;
  color: $color.onAccent;
  background-color: $color.accent;
  border: none;
  border-radius: $radius.m;
  padding: $space.m $space.l;
  cursor: pointer;
  &:hover {
    filter: brightness(1.08);
  }
  &:focus-visible {
    outline: $size.focus solid $color.accent;
    outline-offset: $space.xs;
  }
);

export const hint = @@(
  margin: $space.l 0 0;
  color: $color.muted;
  font-size: $font.s;
  line-height: 1.5;
);
