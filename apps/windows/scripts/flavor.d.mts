export type Flavor = 'dev' | 'unsigned' | 'release' | 'store';
export const FLAVORS: readonly Flavor[];
export const FLAVOR_WORDS: Record<Flavor, string>;
export const BUILD_NOTES: Record<Flavor, string>;
export function flavorArg(values: { flavor?: string; release?: boolean }): Flavor;
export function artifactSuffix(flavor: string): string;
