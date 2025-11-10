import { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { Err, Ok } from 'ts-results-es';

import { getConfig } from '../../config.js';
import { useRestApi } from '../../restApiInstance.js';
import { GraphQLResponse } from '../../sdks/tableau/apis/metadataApi.js';
import { Server } from '../../server.js';
import { getVizqlDataServiceDisabledError } from '../getVizqlDataServiceDisabledError.js';
import { Tool } from '../tool.js';
import {
  combineFields,
  FieldsResult,
  simplifyReadMetadataResult,
} from './datasourceMetadataUtils.js';
import { getGraphqlQuery } from './getDatasourceMetadata.js';

const paramsSchema = {};

export type GetDatasourceMetadataFixedError =
  | {
      type: 'feature-disabled';
    }
  | {
      type: 'fixed-datasource-not-configured';
      message: string;
    };

export const getGetDatasourceMetadataFixedTool = (
  server: Server,
): Tool<typeof paramsSchema> => {
  const getDatasourceMetadataFixedTool = new Tool({
    server,
    name: 'get-datasource-metadata-fixed',
    description: `
    This tool retrieves field metadata for a pre-configured datasource by taking the basic, high level, metadata results from Tableau's VizQL Data Service and enriches them with additional context provided by Tableau's Metadata API.
    This tool uses the datasource LUID configured in the FIXED_DATASOURCE_LUID environment variable.
    The fields provided by this tool will contain properties such as name and dataType, but may also expose richer context such as descriptions, dataCategories, roles, etc.
    This tool should be used for getting the metadata to ground the use of a tool that queries Tableau published data sources.
    `,
    paramsSchema,
    annotations: {
      title: 'Get Datasource Metadata (Fixed Datasource)',
      readOnlyHint: true,
      openWorldHint: false,
    },
    callback: async (_args, { requestId }): Promise<CallToolResult> => {
      const config = getConfig();

      return await getDatasourceMetadataFixedTool.logAndExecute<
        FieldsResult,
        GetDatasourceMetadataFixedError
      >({
        requestId,
        args: {},
        callback: async () => {
          if (!config.fixedDatasourceLuid) {
            return new Err({
              type: 'fixed-datasource-not-configured',
              message:
                'FIXED_DATASOURCE_LUID environment variable is not configured. This tool requires a fixed datasource LUID to be set.',
            });
          }

          const datasourceLuid = config.fixedDatasourceLuid;
          const query = getGraphqlQuery(datasourceLuid);

          return await useRestApi({
            config,
            requestId,
            server,
            jwtScopes: ['tableau:content:read', 'tableau:viz_data_service:read'],
            callback: async (restApi) => {
              // Fetching metadata from VizQL Data Service API.
              const readMetadataResult = await restApi.vizqlDataServiceMethods.readMetadata({
                datasource: {
                  datasourceLuid,
                },
              });

              if (readMetadataResult.isErr()) {
                return Err({ type: 'feature-disabled' });
              }

              if (config.disableMetadataApiRequests) {
                // Exit early since requests to the Tableau Metadata API are disabled.
                return Ok(simplifyReadMetadataResult(readMetadataResult.value));
              }

              let listFieldsResult: GraphQLResponse;

              try {
                // Fetching metadata from Tableau Metadata API.
                // Using try-catch here since requests could fail if the service is not enabled.
                listFieldsResult = await restApi.metadataMethods.graphql(query);
              } catch {
                return Ok(simplifyReadMetadataResult(readMetadataResult.value));
              }

              // Combine the results from the VizQL Data Service API and the Tableau Metadata API.
              return Ok(combineFields(readMetadataResult.value, listFieldsResult));
            },
          });
        },
        constrainSuccessResult: (fields) => {
          return {
            type: 'success',
            result: fields,
          };
        },
        getErrorText: (error: GetDatasourceMetadataFixedError) => {
          switch (error.type) {
            case 'feature-disabled':
              return getVizqlDataServiceDisabledError();
            case 'fixed-datasource-not-configured':
              return error.message;
          }
        },
      });
    },
  });

  return getDatasourceMetadataFixedTool;
};
