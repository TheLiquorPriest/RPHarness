export type Fields = Record<string, unknown>;
export declare function mapping(value: unknown): value is Fields;
export declare function renderTemplate(template: string, vars?: Fields): string;
export declare function parseYaml(source: string): Fields;
export declare function parseFrontmatter(source: string): {
    header: Fields;
    body: string;
    disabled: boolean;
};
//# sourceMappingURL=render.d.ts.map