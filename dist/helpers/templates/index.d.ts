import type { FileText, JsonValue, Moved } from "../../contracts/host-types.ts";
export interface TemplateAt {
    readonly path: string;
    readonly firstLine?: number;
}
export interface TemplateProblem {
    readonly path: string;
    readonly line?: number;
    readonly message: string;
}
export type TemplateFields = Record<string, unknown>;
export interface TemplateRender {
    text?: string;
    missing: string[];
    problems: TemplateProblem[];
}
export declare function templateOf(text: string, at?: TemplateAt): (fields?: TemplateFields) => TemplateRender;
export declare function renderTemplate(text: string, fields?: TemplateFields, at?: TemplateAt): TemplateRender;
export declare function ownName(definition: string, name: string): string;
export interface WordedPart {
    readonly format: "lines" | "template";
}
export type Wording = "general" | "own" | "merged";
export declare function wordingOf(general: WordedPart | undefined, own: WordedPart | undefined): Wording;
export interface LinesOf<T> {
    readonly names: readonly string[];
    readonly lines: ReadonlyMap<string, T>;
}
export declare function mergedLineSet<T>(general: LinesOf<T>, own: LinesOf<T>): {
    names: string[];
    lines: Map<string, T>;
};
export declare const FIRST_MARK = "first:";
export declare const AT_HAND_MARK = "at-hand:";
export declare function firstOff(ref: string): string;
export declare function marksOff(ref: string): string;
export declare function readList(value: unknown): JsonValue[] | undefined;
export interface Moves {
    definition(name: string): string;
    skill(name: string): string;
    family(name: string): string;
    window(name: string): string;
    pattern(pattern: string): string;
    address(to: string): string;
    member(who: string): string;
    formerly(definition: string): string[];
    skillFormerly(name: string): string[];
    windowFormerly(name: string): string[];
    readonly circles: readonly (readonly string[])[];
    readonly added: {
        readonly tools: ReadonlySet<string>;
        readonly families: ReadonlySet<string>;
    };
    readonly none: boolean;
}
export declare function movesOf(moved: Moved | undefined): Moves;
export declare const NO_MOVES: Moves;
export declare const DEFINITION_FIELDS: readonly ["name", "description", "tier", "lane", "profile", "connection", "model", "effort", "tools", "out_of_reach", "reads", "given", "opening", "starts", "purposes", "skills", "speaks", "standing", "writer", "limits", "sampling", "disabled", "enabled"];
export interface ParsedDefinition {
    readonly name: string;
    readonly description?: string;
    readonly tier?: string;
    readonly lane?: string;
    readonly profile?: string;
    readonly standing?: boolean;
    readonly writer?: string;
    readonly tools?: readonly string[];
    readonly outOfReach?: readonly string[];
    readonly reads?: readonly string[];
    readonly given?: readonly string[];
    readonly starts?: readonly string[];
    readonly limits?: Record<string, unknown>;
    readonly header: Record<string, unknown>;
    readonly body: string;
    readonly disabled: boolean;
}
export declare function parseDefinition(file: Pick<FileText, "path" | "text">, name: string, _rest?: readonly unknown[], _allDefs?: {
    has(name: string): boolean;
}, moves?: Moves): {
    definition?: ParsedDefinition;
    problems: TemplateProblem[];
};
//# sourceMappingURL=index.d.ts.map