export interface CircularOneOf<IgnoreCircular extends boolean = false> {
  type: "array";
  items: {
    oneOf: [
      { title: "String"; type: "string" },
      {
        title: "Nested";
        type: "object";
        properties: { name: { type: "string" }; entries: IgnoreCircular extends true ? { $ref: "#" } : CircularOneOf };
      },
    ];
  };
}
