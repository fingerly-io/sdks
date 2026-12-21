/**
 * Builds console-snippets.json: the steps the dashboard prints for each proxy
 * kind, with the template files embedded as they ship. `/k7x2qm4a` and
 * `fly_px_production_…` are the placeholders the dashboard fills in with the
 * proxy's own path and key.
 *
 *   node scripts/console-snippets.mjs          write the file
 *   node scripts/console-snippets.mjs --check  fail when it is out of date
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
export const OUTPUT = `${ROOT}console-snippets.json`

const KEY = 'fly_px_production_…'
const read = (path) => readFileSync(`${ROOT}${path}`, 'utf8')

/**
 * What the steps that prompt for the key say. The key is read with `read -rs`
 * and written by shell builtins, so it never sits on a command line: not in
 * the shell history, not in the process list. The prompt comes last in its
 * block, so lines pasted after it cannot be read as the key.
 */
const PROMPT = 'The prompt does not echo: paste the proxy key and press Enter. It never appears on a command line, so it stays out of your shell history and the process list.'

/** Writes FINGERLY_PROXY_KEY=<key> to an environment file only its owner can read, from the prompt. */
const envFilePrompt = (file) => [
  `install -m 600 /dev/null ${file}`,
  "printf 'Proxy key: ' && read -rs proxy_key && echo &&",
  `  printf 'FINGERLY_PROXY_KEY=%s\\n' "$proxy_key" > ${file}; unset proxy_key`,
  '',
].join('\n')

/** The Caddyfile's matcher, handle block and handle_errors block, without the example site around them. */
function caddyHandleBlock() {
  const lines = read('caddy/Caddyfile').split('\n')
  const start = lines.indexOf('www.example.com {') + 1
  const errors = lines.indexOf('\thandle_errors {')
  const end = lines.findIndex((line, index) => index > errors && line === '\t}')
  if (start < 1 || errors < start || end < 0 || !lines.slice(start, errors).some((line) => line.startsWith('\thandle @fingerly {'))) {
    throw new Error('caddy/Caddyfile: handle and handle_errors blocks not found')
  }
  return `${lines.slice(start, end + 1).map((line) => line.replace(/^\t/, '')).join('\n')}\n`
}

/** A file without its leading comment lines. */
function withoutLeadingComments(text) {
  const lines = text.split('\n')
  const first = lines.findIndex((line) => !line.startsWith('#'))
  return lines.slice(first).join('\n')
}

const browserStep = {
  title: 'Point the browser SDK at the path',
  text: 'Pass the path as the endpoint. The SDK posts to it exactly as given.',
  label: 'JavaScript',
  code: `import { ConsentState, load } from '@fingerly/web-js'\n\nconst fingerly = await load({\n  apiKey: 'fly_pk_production_…',\n  endpoints: '/k7x2qm4a',\n  consent: ConsentState.Granted, // only once the visitor has agreed, or you know none is needed\n})\n`,
}

export function build() {
  return {
    nginx: {
      steps: [
        {
          title: 'Add the proxy location',
          text: 'Save this as /etc/nginx/snippets/fingerly.conf.',
          label: '/etc/nginx/snippets/fingerly.conf',
          code: read('nginx/fingerly.conf'),
        },
        {
          title: 'Add the response filter',
          text: 'Save this as /etc/nginx/fingerly.js. The location runs it with the njs module, version 0.7.7 or newer, so only the relayed response headers reach the page. The nginx Docker image has the module, its -slim tags do not. With the Linux packages from nginx.org, install nginx-module-njs; with Debian\'s own packages, libnginx-mod-http-js.',
          label: '/etc/nginx/fingerly.js',
          code: read('nginx/fingerly.js'),
        },
        {
          title: 'Store the proxy key',
          text: `In its own file, readable only by root. Keep it out of version control. ${PROMPT}`,
          label: 'Terminal',
          code: [
            'sudo install -m 600 -o root -g root /dev/null /etc/nginx/fingerly-proxy-key.conf',
            "printf 'Proxy key: ' && read -rs proxy_key && echo &&",
            `  printf 'set $fingerly_proxy_key "%s";\\n' "$proxy_key" | sudo tee /etc/nginx/fingerly-proxy-key.conf >/dev/null; unset proxy_key`,
            '',
          ].join('\n'),
        },
        {
          title: 'Include it in your site',
          text: 'Load the njs module in the main context, define the native SDK platform allowlist in http and include the snippet inside the server block that serves your pages. Debian\'s own package adds the load_module line itself: leave it out there, because a second one fails nginx -t.',
          label: 'nginx.conf',
          code: [
            '# Main context, beside the other load_module lines.',
            'load_module modules/ngx_http_js_module.so;',
            '',
            '# In http:',
            'map "$http_origin:$http_x_fingerly_sdk_platform" $fingerly_platform {',
            '    default "";',
            '    "~^:(ios|android|react-native|react-native-ios|react-native-android|flutter|flutter-ios|flutter-android|lynx-ios|lynx-android|capacitor|kotlin-multiplatform)$" $1;',
            '}',
            '',
            'server {',
            '    server_name www.example.com;',
            '    include /etc/nginx/snippets/fingerly.conf;',
            '    # ...',
            '}',
            '',
          ].join('\n'),
        },
        {
          title: 'Reload nginx',
          text: 'Behind a load balancer, set up the realip module first so the visitor address is right.',
          label: 'Terminal',
          code: 'sudo nginx -t && sudo systemctl reload nginx\n',
        },
        browserStep,
      ],
    },
    caddy: {
      steps: [
        {
          title: 'Add the two blocks',
          text: 'First in the site block that serves your pages. If your site has its own handle_errors, put the inner handle block first inside it instead of adding a second one.',
          label: 'Caddyfile',
          code: caddyHandleBlock(),
        },
        {
          title: 'Store the proxy key',
          text: `In its own file, readable only by root, as the environment of the Caddy process, never in the Caddyfile. ${PROMPT}`,
          label: 'Terminal',
          code: [
            'sudo install -m 600 -o root -g root /dev/null /etc/caddy/fingerly.env',
            "printf 'Proxy key: ' && read -rs proxy_key && echo &&",
            `  printf 'FINGERLY_PROXY_KEY=%s\\n' "$proxy_key" | sudo tee /etc/caddy/fingerly.env >/dev/null; unset proxy_key`,
            '',
          ].join('\n'),
        },
        {
          title: 'Give Caddy the file',
          text: 'Run sudo systemctl edit caddy and add these lines. systemd reads the file as root before it starts Caddy. Never put the key itself in the override: unit files are readable by every user, and systemctl show prints them.',
          label: 'Service override',
          code: '[Service]\nEnvironmentFile=/etc/caddy/fingerly.env\n',
        },
        {
          title: 'Restart Caddy',
          text: 'A restart, so Caddy sees the new environment. Behind a load balancer, set trusted_proxies and trusted_proxies_strict first so the visitor address is right.',
          label: 'Terminal',
          code: 'sudo systemctl restart caddy\n',
        },
        browserStep,
      ],
    },
    vercel: {
      steps: [
        {
          title: 'Add middleware.ts',
          text: 'At the root of your project, beside package.json.',
          label: 'middleware.ts',
          code: read('vercel/middleware.ts'),
        },
        {
          title: 'Add the proxy key',
          text: 'As a sensitive environment variable. The CLI prompts for the value: paste the proxy key, so it stays out of your shell history.',
          label: 'Terminal',
          code: 'vercel env add FINGERLY_PROXY_KEY production --sensitive\n',
        },
        {
          title: 'Deploy',
          text: 'The middleware runs on the next production deployment.',
          label: 'Terminal',
          code: 'vercel deploy --prod\n',
        },
        browserStep,
      ],
    },
    netlify: {
      steps: [
        {
          title: 'Add the edge function',
          text: 'Save this as netlify/edge-functions/relay.ts.',
          label: 'netlify/edge-functions/relay.ts',
          code: read('netlify/edge-functions/relay.ts'),
        },
        {
          title: 'Bind it to the path',
          text: 'Add this to netlify.toml at the root of your site.',
          label: 'netlify.toml',
          code: withoutLeadingComments(read('netlify/netlify.toml')),
        },
        {
          title: 'Add the proxy key',
          text: 'In the Netlify UI, as an environment variable with the Functions scope. Use the UI rather than netlify env:set, which takes the value on the command line and so leaves the key in your shell history. On a plan without scopes there is none to choose: the variable applies everywhere, edge functions included.',
          label: 'Project configuration > Environment variables',
          code: `Key:    FINGERLY_PROXY_KEY\nValue:  ${KEY}\nScopes: Functions\n`,
        },
        {
          title: 'Deploy',
          text: 'The function runs on the next production deploy.',
          label: 'Terminal',
          code: 'netlify deploy --prod\n',
        },
        browserStep,
      ],
    },
    'aws-cloudfront': {
      steps: [
        {
          title: 'Create the function',
          text: 'CloudFront > Functions > Create function, runtime cloudfront-js-2.0. Paste this, save and publish.',
          label: 'function.js',
          code: read('aws-cloudfront/function.js'),
        },
        {
          title: 'Add the origin',
          text: 'In the distribution that serves your site. CloudFront always overwrites a viewer-sent header of the same name.',
          label: 'Origin',
          code: [
            'Origin domain:  api.fingerly.io',
            'Protocol:       HTTPS only',
            `Custom header:  x-fingerly-proxy-key = ${KEY}`,
            '',
          ].join('\n'),
        },
        {
          title: 'Add the cache behavior',
          text: 'Associate the function with both the viewer request and the viewer response.',
          label: 'Cache behavior',
          code: [
            'Path pattern:            /k7x2qm4a',
            'Origin:                  api.fingerly.io',
            'Viewer protocol policy:  HTTPS only',
            'Allowed HTTP methods:    GET, HEAD, OPTIONS, PUT, POST, PATCH, DELETE',
            'Cache policy:            CachingDisabled',
            'Origin request policy:   AllViewerExceptHostHeader',
            'Viewer request:          CloudFront Functions, the function above',
            'Viewer response:         CloudFront Functions, the function above',
            '',
          ].join('\n'),
        },
        {
          title: 'Or, with CloudFormation, store the key',
          text: `Instead of the three steps above, merge cloudformation.yaml from the template into your distribution's template and give the key as its FingerlyProxyKey parameter: in the CloudFormation console, where the field is masked, or from a parameters file only you can read. Never pass it inline with --parameter-overrides, which puts it on the command line. ${PROMPT}`,
          label: 'Terminal',
          code: [
            'install -m 600 /dev/null fingerly-params.json',
            "printf 'Proxy key: ' && read -rs proxy_key && echo &&",
            `  printf '["FingerlyProxyKey=%s"]\\n' "$proxy_key" > fingerly-params.json; unset proxy_key`,
            '',
          ].join('\n'),
        },
        {
          title: 'Deploy the stack and remove the file',
          text: 'Parameters you do not name keep the stack\'s current values.',
          label: 'Terminal',
          code: [
            'aws cloudformation deploy --stack-name YOUR_STACK --template-file YOUR_TEMPLATE.yaml \\',
            '  --parameter-overrides file://fingerly-params.json; rm -f fingerly-params.json',
            '',
          ].join('\n'),
        },
        browserStep,
      ],
    },
    container: {
      steps: [
        {
          title: 'Save the service',
          text: 'Save this as server.mjs in an empty folder.',
          label: 'server.mjs',
          code: read('container/server.mjs'),
        },
        {
          title: 'Save its Dockerfile',
          text: 'Beside server.mjs. The image has no dependencies and runs as an unprivileged user.',
          label: 'Dockerfile',
          code: read('container/Dockerfile'),
        },
        {
          title: 'Build the image',
          text: 'From the folder.',
          label: 'Terminal',
          code: 'docker build -t site-relay .\n',
        },
        {
          title: 'Store the proxy key',
          text: `In an environment file only you can read. Keep it out of version control. ${PROMPT}`,
          label: 'Terminal',
          code: envFilePrompt('site-relay.env'),
        },
        {
          title: 'Run it',
          text: 'remote is right only when visitors connect to the container directly. With a proxy or load balancer in front, as in the next step, use header:<name> for a header it overwrites, or xff:<n> for the n-th X-Forwarded-For entry from the right. Otherwise every visitor is recorded with that proxy\'s address.',
          label: 'Terminal',
          code: [
            'docker run -d --name site-relay --restart unless-stopped -p 8080:8080 \\',
            '  --env-file site-relay.env \\',
            '  -e FINGERLY_PATH=/k7x2qm4a -e FINGERLY_CLIENT_IP_SOURCE=remote \\',
            '  site-relay',
            '',
          ].join('\n'),
        },
        {
          title: 'Route the path to it',
          text: 'From the proxy or load balancer in front, send exactly this path on your site\'s host to the container, POST bodies included.',
          label: 'Routing',
          code: 'POST https://www.example.com/k7x2qm4a  ->  http://site-relay:8080/k7x2qm4a\n',
        },
        browserStep,
      ],
    },
    traefik: {
      steps: [
        {
          title: 'Save the service',
          text: 'Save this as site-relay/server.mjs beside your compose file.',
          label: 'site-relay/server.mjs',
          code: read('container/server.mjs'),
        },
        {
          title: 'Save its Dockerfile',
          text: 'Beside it, as site-relay/Dockerfile.',
          label: 'site-relay/Dockerfile',
          code: read('container/Dockerfile'),
        },
        {
          title: 'Add it to your compose project',
          text: 'In the project Traefik routes with its Docker provider, on a network Traefik can reach. Add entrypoints and tls labels if your other routers have them.',
          label: 'docker-compose.yml',
          code: read('traefik/docker-compose.yml'),
        },
        {
          title: 'Store the proxy key',
          text: `In site-relay.env beside your compose file, readable only by you. Keep it out of version control. ${PROMPT}`,
          label: 'Terminal',
          code: envFilePrompt('site-relay.env'),
        },
        {
          title: 'Start it',
          text: 'Compose passes the key from site-relay.env to the container.',
          label: 'Terminal',
          code: 'docker compose up -d --build site-relay\n',
        },
        browserStep,
      ],
    },
    'gcp-cloud-run': {
      steps: [
        {
          title: 'Save the service',
          text: 'Save this as server.mjs in an empty folder.',
          label: 'server.mjs',
          code: read('gcp-cloud-run/server.mjs'),
        },
        {
          title: 'Save its package.json',
          text: 'Beside server.mjs. Buildpacks build the service from it; no Dockerfile is needed.',
          label: 'package.json',
          code: read('gcp-cloud-run/package.json'),
        },
        {
          title: 'Store the proxy key',
          text: `In Secret Manager. ${PROMPT}`,
          label: 'Terminal',
          code: [
            "printf 'Proxy key: ' && read -rs proxy_key && echo &&",
            `  printf '%s' "$proxy_key" | gcloud secrets create first-party-relay-key --data-file=-; unset proxy_key`,
            '',
          ].join('\n'),
        },
        {
          title: 'Let the service read the key',
          text: 'Give the service\'s runtime service account access to the secret.',
          label: 'Terminal',
          code: [
            'gcloud secrets add-iam-policy-binding first-party-relay-key \\',
            '  --member=serviceAccount:PROJECT_NUMBER-compute@developer.gserviceaccount.com \\',
            '  --role=roles/secretmanager.secretAccessor',
            '',
          ].join('\n'),
        },
        {
          title: 'Deploy',
          text: 'From the folder. The ingress setting means only your load balancer can reach it.',
          label: 'Terminal',
          code: [
            'gcloud run deploy site-relay --source . --region=europe-west1 \\',
            '  --ingress=internal-and-cloud-load-balancing --allow-unauthenticated \\',
            '  --set-env-vars=FINGERLY_PATH=/k7x2qm4a \\',
            '  --set-secrets=FINGERLY_PROXY_KEY=first-party-relay-key:latest',
            '',
          ].join('\n'),
        },
        {
          title: 'Add it to your load balancer',
          text: 'A serverless NEG and a backend service. Use the scheme your load balancer uses: EXTERNAL_MANAGED, or EXTERNAL for the classic one.',
          label: 'Terminal',
          code: [
            'gcloud compute network-endpoint-groups create site-relay-neg \\',
            '  --region=europe-west1 --network-endpoint-type=serverless \\',
            '  --cloud-run-service=site-relay',
            'gcloud compute backend-services create site-relay-backend \\',
            '  --global --load-balancing-scheme=EXTERNAL_MANAGED',
            'gcloud compute backend-services add-backend site-relay-backend \\',
            '  --global --network-endpoint-group=site-relay-neg \\',
            '  --network-endpoint-group-region=europe-west1',
            '',
          ].join('\n'),
        },
        {
          title: 'Route the path to it',
          text: 'In the URL map that serves your site. If your host already has a path matcher, add a path rule for /k7x2qm4a to it instead (Load balancing > Edit > Routing rules).',
          label: 'Terminal',
          code: [
            'gcloud compute url-maps add-path-matcher URL_MAP --global \\',
            '  --path-matcher-name=site --default-service=YOUR_SITE_BACKEND \\',
            '  --new-hosts=www.example.com --path-rules=/k7x2qm4a=site-relay-backend',
            '',
          ].join('\n'),
        },
        browserStep,
      ],
    },
  }
}

export function render() {
  return `${JSON.stringify(build(), null, 2)}\n`
}

/**
 * The console's copy, when the panels repository sits beside this one as it
 * does in the workspace. The dashboard prints these steps, and it is a
 * separate repository, so it keeps its own copy; writing both here is what
 * stops the two drifting.
 */
const CONSOLE_COPY = fileURLToPath(new URL('../../../../panels/apps/client/app/data/proxy-templates.json', import.meta.url))
const consoleRepo = fileURLToPath(new URL('../../../../panels/apps/client/app/', import.meta.url))

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const next = render()
  const outputs = existsSync(consoleRepo) ? [OUTPUT, CONSOLE_COPY] : [OUTPUT]
  if (process.argv.includes('--check')) {
    for (const output of outputs) {
      let current = ''
      try {
        current = readFileSync(output, 'utf8')
      } catch {
        // Missing counts as out of date.
      }
      if (current !== next) {
        console.error(`${output} is out of date: run \`pnpm run snippets\`.`)
        process.exit(1)
      }
    }
  } else {
    for (const output of outputs) {
      mkdirSync(dirname(output), { recursive: true })
      writeFileSync(output, next)
    }
  }
}
