import * as cdk from 'aws-cdk-lib/core';
import { Construct } from 'constructs';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as apigateway from 'aws-cdk-lib/aws-apigateway';
import * as s3n from 'aws-cdk-lib/aws-s3-notifications';


export class ServerTaskStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

  
    // ==========================================
    // 1. Create DynamoDB table for tasks
    // ==========================================

    const tasksTable = new dynamodb.Table(
      this, 'TasksTable', 
      {
        partitionKey: { 
          name: 'taskId', 
          type: dynamodb.AttributeType.STRING 
        },        

        sortKey: { 
          name: 'userId', 
          type: dynamodb.AttributeType.STRING 
        },
        
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        
        removalPolicy: cdk.RemovalPolicy.DESTROY, // For development
    });

    // Add secondary index for querying by userId

    tasksTable.addGlobalSecondaryIndex(
      {
        indexName: 'UserIdIndex',

        partitionKey: { 
          name: 'userId', 
          type: dynamodb.AttributeType.STRING 
        },

        sortKey: { 
          name: 'createdAt', 
          type: dynamodb.AttributeType.STRING 
        },
    });


    // ==========================================
    // 2. S3 bucket for task images
    // ==========================================

    const taskImagesBucket = new s3.Bucket(this, 'TaskImagesBucket', 
      {      
        blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,

        encryption: s3.BucketEncryption.S3_MANAGED,

        cors: [
          {
            allowedOrigins: ['http://localhost:5173'],

            allowedMethods: [
              s3.HttpMethods.GET,
              s3.HttpMethods.PUT,
            ],

            allowedHeaders: ['*'],
          },
        ],

        removalPolicy: cdk.RemovalPolicy.DESTROY,

        autoDeleteObjects: true,
    });

    // IAM Role for Lambda

    const taskLambdaRole = new iam.Role(this, 'TaskLambdaRole', 
      {
        assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),

        description: 'Task execution role for my Lambda function',
        
        // Include AWSLambdaBasicExecutionRole if you want CloudWatch Logs access
        managedPolicies: [
          iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole'),
        ],
    });
    
    // custom inline permissions to the role

    taskLambdaRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,

        actions: ['s3:GetObject', 's3:PutObject'],

        resources: [taskImagesBucket.bucketArn + '/*'],  // ['arn:aws:s3:::my-example-bucket/*']
      })
    );    

    // ==========================================
    // 3. Lambda function for task operations
    // ==========================================

    const taskApiKey = process.env.TASK_API_KEY;

    if (!taskApiKey) {
      throw new Error(
        'TASK_API_KEY must be set before CDK deployment.'
      );
    }

    const taskFunction = new lambda.Function(this, 'TaskFunc', 
      {
        runtime: lambda.Runtime.PYTHON_3_14,

        handler: 'app.lambda_handler',

        code: lambda.Code.fromAsset('../server-task/lambda'),

        role: taskLambdaRole,

        memorySize: 128,

        timeout: cdk.Duration.seconds(10),        

        environment: {
          TABLE_NAME: tasksTable.tableName,
          TASK_API_KEY: taskApiKey,
        },
    });

    // Add permissions for DynamoDB, S3, and Rekognition
    // Read S3 bucket + write to DynamoDB table
   
    tasksTable.grantReadWriteData(taskFunction);

    //  Grant S3 Read & Rekognition Permissions

    taskImagesBucket.grantRead(taskFunction);   

    taskFunction.addToRolePolicy(new iam.PolicyStatement({

      actions: ['rekognition:DetectLabels'],

      resources: ['*'],
    }));

    // Add S3 Upload Event Notification
    
    taskImagesBucket.addEventNotification(
      s3.EventType.OBJECT_CREATED,

      new s3n.LambdaDestination(taskFunction),

      { suffix: '.jpg' } // Optional: filter by prefix or suffix
    );

    // ==========================================
    // 4. API Gateway HTTP API
    // ==========================================

    const taskApi = new apigwv2.HttpApi(this, 'TaskApi', {   // Added CORS configuration to allow requests from the frontend
      corsPreflight: {
      allowOrigins: apigateway.Cors.ALL_ORIGINS,
      // allowMethods: apigateway.Cors.ALL_METHODS,
      allowHeaders: ['Content-Type'],
      },
    });
    const taskIntegration = new HttpLambdaIntegration('TaskInt', taskFunction);
    
    taskApi.addRoutes(
      {
        path: '/tasks',

        methods: [
          apigwv2.HttpMethod.GET, 

          apigwv2.HttpMethod.POST
        ],

        integration: taskIntegration,
    });
    
    taskApi.addRoutes(
      {
        path: '/tasks/{taskId}',

        methods: [
          apigwv2.HttpMethod.GET
        ],

        integration: taskIntegration,
    });

    // ==========================================
    // 5. CloudFormation outputs
    // ==========================================

    new cdk.CfnOutput(
      this,
      'TasksTableName',
      {
        value: tasksTable.tableName,
      }
    );

    new cdk.CfnOutput(
      this,
      'ImagesBucketName',
      {
        value: taskImagesBucket.bucketName,
      }
    );

    new cdk.CfnOutput(
      this,
      'TasksFunctionName',
      {
        value: taskFunction.functionName,
      }
    );

    new cdk.CfnOutput(
      this,
      'ServerTaskApiUrl',
      {
        value: taskApi.apiEndpoint,
      }
    );

  }
}
