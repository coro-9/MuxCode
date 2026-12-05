/** Reviewed public identifiers from the signed desktop distribution. All
 * endpoints and scopes are fixed in the connector descriptors. */
export interface PublisherOAuth {
  readonly githubClientId?: string;
  readonly googleDesktopClientId?: string;
}

export function publisherOAuth(value: unknown): PublisherOAuth {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => key !== 'githubClientId' && key !== 'googleDesktopClientId'))
    throw Error('Invalid publisher OAuth configuration. Only public client identifiers are accepted.');
  const { githubClientId, googleDesktopClientId } = value as Record<string, unknown>;
  if (githubClientId != null && (typeof githubClientId !== 'string' ||
      !/^(?:[a-f\d]{20}|Ov23li[A-Za-z0-9]{14})$/i.test(githubClientId))) throw Error('Invalid public GitHub OAuth client ID.');
  if (googleDesktopClientId != null && (typeof googleDesktopClientId !== 'string' || googleDesktopClientId.length > 256 ||
      !/^[0-9]+(?:-[a-z0-9-]+)?\.apps\.googleusercontent\.com$/i.test(googleDesktopClientId)))
    throw Error('Invalid public Google Desktop OAuth client ID.');
  return { githubClientId: githubClientId ?? undefined, googleDesktopClientId: googleDesktopClientId ?? undefined };
}

export function requirePublisherOAuth(value: unknown): PublisherOAuth {
  const clients = publisherOAuth(value);
  if (!clients.githubClientId || !clients.googleDesktopClientId)
    throw Error('Public release requires MuxCode production GitHub OAuth and Google Desktop client IDs in config.publisherOAuth.');
  return clients;
}
