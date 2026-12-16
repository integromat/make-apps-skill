# Public Hacker News reads

A deliberately narrow, manually transcribed subset of [Hacker News API v0](https://github.com/HackerNews/API).
The test covers a known public story and the maximum item number. An unknown item can yield JSON null.
Do not infer a complete news client or support for deleted stories from this sample.

````yaml
openapi: 3.1.0
info: { title: Hacker News Reads, version: "0" }
servers: [{ url: https://hacker-news.firebaseio.com/v0 }]
security: []
paths:
  /maxitem.json:
    get:
      operationId: getMaxItem
      responses:
        "200":
          description: The maximum item ID
          content:
            application/json:
              schema: { type: integer, minimum: 1 }
  /item/{itemId}.json:
    get:
      operationId: getStory
      parameters:
        - { name: itemId, in: path, required: true, schema: { type: integer, minimum: 1 } }
      responses:
        "200":
          description: A public story
          content:
            application/json:
              schema:
                type: object
                required: [id, type]
                properties:
                  id: { type: integer }
                  type: { type: string }
                  title: { type: string }
                  kids: { type: array, items: { type: integer } }
````
