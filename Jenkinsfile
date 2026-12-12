pipeline {
  agent any
  environment {
    IMAGE = 'YOUR_DOCKERHUB_USER/inventory-api'
    DATABASE_URL = 'postgres://app:app@localhost:5434/inventory'
    DEPLOY_HOST = 'YOUR_EC2_HOSTNAME'
    DEPLOY_USER = 'ec2-user'
  }
  stages {
    stage('Install') {
      steps {
        sh 'node --version'
        sh 'npm ci'
      }
    }
    stage('Lint') {
      steps {
        sh 'npm run lint'
      }
    }
    stage('Test') {
      steps {
        sh 'docker compose -p inventory-api-ci -f docker-compose.test.yml up -d --wait db'
        sh 'npm run migrate'
        sh 'npm test'
      }
      post {
        always {
          sh 'docker compose -p inventory-api-ci -f docker-compose.test.yml down --remove-orphans'
        }
      }
    }
    stage('Set image tag') {
      steps {
        script {
          env.IMAGE_TAG = sh(script: 'git rev-parse --short=7 HEAD', returnStdout: true).trim()
        }
      }
    }
    stage('Build image') {
      steps {
        sh 'docker build --pull -t "$IMAGE:$IMAGE_TAG" .'
      }
    }
    stage('Push image') {
      steps {
        withCredentials([usernamePassword(
          credentialsId: 'dockerhub',
          usernameVariable: 'DH_USER',
          passwordVariable: 'DH_PASS'
        )]) {
          script {
            try {
              sh '''
                set +x
                echo "$DH_PASS" | docker login --username "$DH_USER" --password-stdin
                docker push "$IMAGE:$IMAGE_TAG"
              '''
            } finally {
              sh(script: 'docker logout', returnStatus: true)
            }
          }
        }
      }
    }
    stage('Deploy production') {
      when {
        branch 'main'
      }
      steps {
        sshagent(credentials: ['ec2-ssh']) {
          sh '''
            ssh "$DEPLOY_USER@$DEPLOY_HOST" 'mkdir -p "$HOME/inventory-api/scripts"'
            scp docker-compose.prod.yml "$DEPLOY_USER@$DEPLOY_HOST:inventory-api/docker-compose.prod.yml"
            scp scripts/deploy.sh "$DEPLOY_USER@$DEPLOY_HOST:inventory-api/scripts/deploy.sh"
            ssh "$DEPLOY_USER@$DEPLOY_HOST" \
              "cd inventory-api && IMAGE='$IMAGE' TAG='$IMAGE_TAG' bash scripts/deploy.sh"
          '''
        }
      }
    }
  }
}
