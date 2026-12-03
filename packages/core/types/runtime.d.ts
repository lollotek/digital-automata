/**
 * Globali presenti sia nel browser sia in Node, senza tirare dentro i tipi del DOM
 * o di Node (il core deve girare in entrambi).
 */
declare function structuredClone<T>(value: T): T;
