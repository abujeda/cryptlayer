FROM node:22-alpine AS build
WORKDIR /app
COPY package.json ./
COPY public/ public/
COPY config.json.sample public/config.json
RUN set -e; for file in public/*.js; do node --check "$file"; done
RUN node --input-type=module -e 'import {sizeLimit} from "./public/workflow.js"; import {readFileSync} from "node:fs"; sizeLimit(JSON.parse(readFileSync("public/config.json")).maxFileSizeMB)'

FROM build AS test
COPY tests/*.test.js tests/
CMD ["npm", "test"]

FROM nginx:alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/public/ /usr/share/nginx/html/
# Apply the same site-wide response headers as Cloudflare Pages.
RUN cd /usr/share/nginx/html && \
    sed -n 's/^  \([^:]*\): \(.*\)$/add_header \1 "\2" always;/p' _headers > /etc/nginx/site-headers.conf && \
    rm _headers && nginx -t
