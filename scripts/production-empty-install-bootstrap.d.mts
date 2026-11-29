export type EmptyInstallSchemaInventory = {
  hasAdditionalSchemas: boolean;
  hasRelations: boolean;
  hasRoutines: boolean;
  hasTypes: boolean;
  hasExtensions: boolean;
};

export function readEmptyInstallSchemaInventory(prisma: {
  $queryRawUnsafe<T = unknown>(query: string): Promise<T>;
}): Promise<EmptyInstallSchemaInventory | undefined>;
