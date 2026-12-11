/** Public fields for one cut. IDs are bare UUIDs, and times are milliseconds on the final movie. */
export type PublishedMetadata = {
  pulseId: string;
  publicationId: string;
  title?: string | null;
  description?: string | null;
  beats: readonly {
    segmentId: string;
    startMs: number;
    endMs: number;
    title?: string | null;
  }[];
};

// XML 1.0 permits tab, LF and CR but excludes the other C0 controls and isolated surrogates.
export function publicText(text: string): string {
  return text.replace(
    /[^\u{9}\u{A}\u{D}\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu,
    '',
  );
}

function xmlText(text: string): string {
  return publicText(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function localizedText(field: 'title' | 'description', value?: string | null): string {
  return value
    ? `<dc:${field}><rdf:Alt><rdf:li xml:lang="x-default">${xmlText(value)}</rdf:li></rdf:Alt></dc:${field}>`
    : '';
}

/** The XMP packet contains only approved fields. Credits and registry links require a known source. */
export function publishedXmp(publication: PublishedMetadata): string {
  const markers = publication.beats.map((beat, index) =>
    [
      '<rdf:li rdf:parseType="Resource">',
      `<xmpDM:name>${xmlText(beat.title || `Beat ${index + 1}`)}</xmpDM:name>`,
      `<xmpDM:startTime>${beat.startMs}</xmpDM:startTime><xmpDM:duration>${beat.endMs - beat.startMs}</xmpDM:duration>`,
      `<pulse:beatID>urn:uuid:${xmlText(beat.segmentId)}</pulse:beatID></rdf:li>`,
    ].join(''),
  );
  return [
    '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
    '<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmpDM="http://ns.adobe.com/xmp/1.0/DynamicMedia/" xmlns:pulse="https://mieweb.github.io/pulse/ns/1.0/">',
    localizedText('title', publication.title),
    localizedText('description', publication.description),
    `<dc:identifier>urn:uuid:${xmlText(publication.pulseId)}</dc:identifier>`,
    `<pulse:publicationID>urn:uuid:${xmlText(publication.publicationId)}</pulse:publicationID>`,
    '<xmpDM:Tracks><rdf:Bag><rdf:li rdf:parseType="Resource"><xmpDM:trackName>Beats</xmpDM:trackName>',
    '<xmpDM:trackType>Chapter</xmpDM:trackType><xmpDM:frameRate>f1000</xmpDM:frameRate><xmpDM:markers><rdf:Seq>',
    ...markers,
    '</rdf:Seq></xmpDM:markers></rdf:li></rdf:Bag></xmpDM:Tracks></rdf:Description></rdf:RDF></x:xmpmeta>',
  ].join('');
}
