export interface Point { x: number; y: number }
export function add(a: number, b: number): number { return a + b; }
export function distance(a: Point, b: Point): number { return Math.hypot(a.x - b.x, a.y - b.y); }
export function fib(n: number): number { return n < 2 ? n : fib(n - 1) + fib(n - 2); }
export async function later<T>(value: T, ms = 5): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), ms));
}
