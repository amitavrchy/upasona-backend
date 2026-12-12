import { embedUrl, providerThumbnail, videoSourceProblem, vimeoId, youtubeId } from './videos.logic.js';

describe('video source helpers', () => {
  it('reads YouTube ids from the common URL shapes', () => {
    for (const url of ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10', 'https://youtu.be/dQw4w9WgXcQ', 'https://www.youtube.com/embed/dQw4w9WgXcQ', 'https://youtube.com/shorts/dQw4w9WgXcQ'])
      expect(youtubeId(url)).toBe('dQw4w9WgXcQ');
    expect(youtubeId('http://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(youtubeId('https://evil.example/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(youtubeId('https://www.youtube.com/watch?v=short')).toBeNull();
  });

  it('reads Vimeo ids', () => {
    expect(vimeoId('https://vimeo.com/76979871')).toBe('76979871');
    expect(vimeoId('https://player.vimeo.com/video/76979871')).toBe('76979871');
    expect(vimeoId('https://vimeo.com/channels/staff')).toBeNull();
  });

  it('validates provider and source together', () => {
    expect(videoSourceProblem('upload', null, 'videos/a.mp4')).toBeNull();
    expect(videoSourceProblem('upload', 'https://x.org/a.mp4', null)).toMatch(/videoKey/);
    expect(videoSourceProblem('youtube', 'https://vimeo.com/76979871', null)).toMatch(/YouTube/);
    expect(videoSourceProblem('url', 'http://x.org/a.mp4', null)).toMatch(/https/);
    expect(videoSourceProblem('url', 'https://x.org/a.mp4', null)).toBeNull();
  });

  it('builds embed and thumbnail URLs', () => {
    expect(embedUrl('youtube', 'https://youtu.be/dQw4w9WgXcQ')).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
    expect(embedUrl('vimeo', 'https://vimeo.com/76979871')).toBe('https://player.vimeo.com/video/76979871');
    expect(embedUrl('url', 'https://x.org/a.mp4')).toBeNull();
    expect(providerThumbnail('youtube', 'https://youtu.be/dQw4w9WgXcQ')).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
  });
});
