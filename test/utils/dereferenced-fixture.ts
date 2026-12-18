type PointerValue<T, Path extends string> = Path extends `${infer Key}/${infer Rest}`
  ? Key extends keyof T
    ? PointerValue<T[Key], Rest>
    : never
  : T[Path & keyof T];

/** For literal fixtures with plain, unescaped local pointers to objects and non-overlapping siblings. */
export type DereferencedFixture<Root, Value = Root> = Value extends { $ref: `#/${infer Path}` }
  ? DereferencedFixture<Root, PointerValue<Root, Path>> & DereferencedFixture<Root, Omit<Value, "$ref">>
  : { [Key in keyof Value]: DereferencedFixture<Root, Value[Key]> };
