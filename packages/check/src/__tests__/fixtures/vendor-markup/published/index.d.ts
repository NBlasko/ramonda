import { Component, type ComponentClassKind } from "@ramonda/core";

type Props = { children?: unknown; href?: string; plain?: boolean; rows?: { id: string }[] };

export declare const NavLink: ComponentClassKind<Props>;
export declare class Teaser extends Component<Props> {}
export declare class Action extends Component<Props> {}
export declare class Row extends Component<Props> {}
export declare class Rows extends Component<Props> {}
export declare class Bullets extends Component<Props> {}
export declare class Keep extends Component<Props> {}
export declare class Twice extends Component<Props> {}
export declare class Parts extends Component<Props> {}
export declare class Maybe extends Component<Props> {}
export declare class Beside extends Component<{ plain?: boolean }> {}
export declare class Guarded extends Component<{ plain?: boolean }> {}
export declare class Handed extends Component<Props> {}
export declare class Rest extends Component<Props> {}
export declare class Styled extends Component<Props> {}
