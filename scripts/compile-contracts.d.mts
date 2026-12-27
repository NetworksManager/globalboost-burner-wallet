export interface Compiled {
  abi: unknown[];
  bytecode: string;
  runtime: string;
}
export const SETTINGS: Record<string, unknown>;
export function compile(withMocks?: boolean): Record<string, Compiled>;
export function compilerVersion(): string;
export function codeHash(runtime: string): string;
