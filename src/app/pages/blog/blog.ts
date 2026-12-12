import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import posts from './published-posts.json';
import { formatPublishDate, latestPosts } from './schedule';

type Post = {
  slug: string;
  title: string;
  description: string;
  date: string;
  publishDate?: string;
  displayDate: string;
};

@Component({
  selector: 'app-blog',
  imports: [RouterLink],
  templateUrl: './blog.html',
  styleUrl: './blog.scss',
})
export class Blog {
  readonly posts: Post[] = latestPosts(posts, posts.length).map((post) => ({
    ...post,
    displayDate: formatPublishDate(post.publishDate || post.date || ''),
  }));
}
