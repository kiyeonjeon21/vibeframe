/** The parts of the Khronos glTF validator this package uses; it ships no types. */
declare module "gltf-validator" {
  export interface ValidatorMessage {
    code: string;
    message: string;
    /** 0 error, 1 warning, 2 information, 3 hint. */
    severity: 0 | 1 | 2 | 3;
    /** JSON pointer of the object at fault, or `offset` for a fault in the GLB container. */
    pointer?: string;
    offset?: number;
  }
  export interface ValidatorReport {
    validatorVersion: string;
    issues: { messages: ValidatorMessage[]; truncated: boolean };
  }
  export interface ValidatorOptions {
    maxIssues?: number;
    ignoredIssues?: string[];
  }
  const validator: {
    validateBytes(data: Uint8Array, options?: ValidatorOptions): Promise<ValidatorReport>;
  };
  export default validator;
}
