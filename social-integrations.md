# Social integrations: implementation constraints

Research checked against the platforms' own developer documentation on November 5, 2026. These are integration requirements, not claims that provider accounts are connected or that any provider's review will succeed. App-user consent, secure server-held tokens, a platform developer app, appropriate callback URLs, and each required permission are prerequisites. Do not use the app owner's private social account as a substitute for the app users' individual authorizations. Do not assume an API is free just because the documentation does not state a fee.

| Platform | Sign-in / connect | Video retrieval | Direct publishing | Main constraint |
|---|---|---|---|---|
| Instagram | Professional Business/Creator account connection is documented; not a general consumer login. | Professional-account media access is documented; copying video into this app is not established by the reviewed pages. | Professional accounts can publish through the Content Publishing API. | Developer app, scopes, and for production third-party users, review and potentially business verification. |
| TikTok | Login Kit for Web. | Display API returns metadata/embeds, not documented source-file import. | Content Posting API Direct Post. | App review and posting audit; unaudited posts are private-only. |
| Facebook | Facebook Login for Web. | General-purpose import of an individual's videos was not established. | Page videos, with correct page roles and permissions. | Developer app, page access and review; Page publishing is not personal-profile publishing. |
| YouTube | Google sign-in; YouTube channel access is separate. | Metadata/embeds, not a documented video-file download/import; YouTube policies restrict downloading. | YouTube Data API video upload. | Google project, OAuth consent, relevant scopes and public-app verification. |
| LinkedIn | OpenID Connect sign-in. | General import of members' video files was not established. | Video post APIs where the app has approval and required permissions. | Community Management access requires application and review; member post reading is restricted. |
| X | OAuth 2.0 user authorization. | Metadata/embeds; original-video import not established. | Upload media then create a post. | Official API is pay-per-use, conflicting with the strict $0 budget. Web sharing is separate. |
| Pinterest | Account OAuth connection documented; general-purpose sign-in is not established. | Video URL access is restricted; general file import not established. | Video Pin creation is documented. | App review, production access tier, user-owned content, and relevant scopes. |
| Snapchat | Login Kit. | Limited public-profile media access requires authorization and partner access; not a personal account library. | Public Profile Story APIs for allowlisted workflows; general personal posting not established. | Public Profile API is allowlisted and restricted. |

## Source links

- Instagram: https://developers.facebook.com/documentation/instagram-platform/content-publishing ; https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login
- TikTok: https://developers.tiktok.com/doc/login-kit-web/ ; https://developers.tiktok.com/doc/display-api-get-started/ ; https://developers.tiktok.com/doc/content-posting-api-get-started
- Facebook: https://developers.facebook.com/docs/facebook-login/web/ ; https://developers.facebook.com/docs/graph-api/reference/page/videos/
- YouTube: https://developers.google.com/youtube/data/reference/rest/v3/videos/insert ; https://developers.google.com/youtube/terms/developer-policies
- LinkedIn: https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/sign-in-with-linkedin-v2 ; https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/videos-api
- X: https://docs.x.com/x-api/getting-started/pricing ; https://docs.x.com/x-api/media/quickstart/media-upload-chunked
- Pinterest: https://developers.pinterest.com/docs/work-with-organic-content-and-users/create-boards-and-pins/ ; https://developers.pinterest.com/docs/key-concepts/access-tiers/
- Snapchat: https://developers.snap.com/snap-kit/login-kit/overview ; https://developers.snap.com/marketing-api/Public-Profile-API/GetStarted

## App status

A user-invoked native Web Share sheet / copy-link fallback is a sharing feature, not an external API connection, social login, importing, or direct publishing. Those integration categories must remain visibly unconnected until actually implemented and tested with authorized accounts and platform access. Where official API terms or pricing make a requested feature unavailable, report the specific limitation rather than simulating success or scraping around platform protections.
