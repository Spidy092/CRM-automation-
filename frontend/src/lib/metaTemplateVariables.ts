export const metaLeadVariables = {
  business_name: { label: 'Business Name', example: 'Green Valley School' },
  email: { label: 'Email', example: 'office@example.com' },
  first_name: { label: 'First Name', example: 'Alex' },
  contact_name: { label: 'Contact Name', example: 'Alex Rao' },
  location: { label: 'Location', example: 'Bangalore' },
} as const;

export type MetaLeadVariable = keyof typeof metaLeadVariables;
export const metaLeadVariableNames = Object.keys(metaLeadVariables) as MetaLeadVariable[];

export function metaBodyVariables(body: string): MetaLeadVariable[] | null {
  const variables: MetaLeadVariable[] = [];
  let unsupported = false;
  const rest = body.replace(/\{\{([a-z_]+)\}\}/g, (_, name: string) => {
    const variable = metaLeadVariableNames.find((candidate) => candidate === name);
    if (!variable || variables.includes(variable)) unsupported = true;
    else variables.push(variable);
    return '';
  });
  return unsupported || rest.includes('{{') ? null : variables;
}

export function previewMetaBody(body: string, values: Partial<Record<MetaLeadVariable, string>>): string {
  const replacements = new Map(metaLeadVariableNames.map((name) => [`{{${name}}}`, values[name]?.trim()]));
  return body.replace(/\{\{[a-z_]+\}\}/g, (token) => replacements.get(token) || token);
}

export function previewMetaBodyWithExamples(body: string): string {
  const examples = Object.fromEntries(
    metaLeadVariableNames.map((name) => [name, metaLeadVariables[name].example]),
  );
  return previewMetaBody(body, examples);
}
