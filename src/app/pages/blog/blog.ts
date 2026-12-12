import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import posts from './published-posts.json';
import content from './published-content.json';
import { coverSrc, coverStyle, coverTone, formatPublishDate, latestPosts, readingMinutes } from './schedule';

type Post = {
  slug: string;
  title: string;
  description: string;
  date: string;
  publishDate?: string;
  image?: string;
  cover?: string;
};

@Component({
  selector: 'app-blog',
  imports: [RouterLink],
  templateUrl: './blog.html',
  styleUrl: './blog.scss',
})
export class Blog {
  readonly posts = latestPosts(posts as Post[], (posts as Post[]).length).map((post) => ({
    ...post,
    minutes: readingMinutes((content as Record<string, string>)[post.slug] || ''),
    tone: coverTone(post.slug),
    coverStyle: coverStyle(post.slug),
    mark: (post.title || 'P').trim().charAt(0).toUpperCase(),
    displayDate: formatPublishDate(post.publishDate || post.date || ''),
    image: coverSrc(post),
  }));
}
