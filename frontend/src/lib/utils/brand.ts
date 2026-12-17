declare const __brand: unique symbol;
export type Brand<T, B extends string> = T & { [__brand]: B };

export type TableName = Brand<string, "tableName">;
export type ImageId = Brand<string, "imageId">;
export type AttributeId = Brand<string, "attributeId">;
export type SchemaId = Brand<string, "schemaId">;
export type ReferenceId = Brand<string, "referenceId">;
export type ClassificationId = Brand<string, "classificationId">;
export type SecurityKeywordId = Brand<string, "securityKeywordId">;
export type ReleasabilityId = Brand<string, "releasabilityId">;
