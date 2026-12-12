import { Component, OnInit, inject } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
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

type Layout = 'list' | 'months' | 'columns';

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

@Component({
  selector: 'app-blog',
  imports: [RouterLink],
  templateUrl: './blog.html',
  styleUrl: './blog.scss',
})
export class Blog implements OnInit {
  private readonly route = inject(ActivatedRoute);

  /** Default is the single-column list. `?layout=months` and `?layout=columns` are previews. */
  layout: Layout = 'list';

  readonly posts: Post[] = latestPosts(posts, posts.length).map((post) => ({
    ...post,
    displayDate: formatPublishDate(post.publishDate || post.date || ''),
  }));

  ngOnInit() {
    const value = this.route.snapshot.queryParamMap.get('layout');
    if (value === 'months' || value === 'columns' || value === 'list') this.layout = value;
  }

  get monthGroups() {
    const groups: { key: string; label: string; posts: Post[] }[] = [];
    for (const post of this.posts) {
      const iso = post.publishDate || post.date || '';
      const key = iso.slice(0, 7);
      const month = Number(iso.slice(5, 7));
      const label = MONTHS[month - 1] ? `${MONTHS[month - 1]} ${iso.slice(0, 4)}` : key;
      const last = groups[groups.length - 1];
      if (last && last.key === key) last.posts.push(post);
      else groups.push({ key, label, posts: [post] });
    }
    return groups;
  }
}
